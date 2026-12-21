// 独立多视图 KDoc / Tiptap / HTML 文档对比组件（P2-T133）。
// 零编辑器运行时、零外部 UI 组件库、零 Tailwind 运行时依赖；
// 交互状态、逐块依赖缓存、资源解析与键盘守卫统一收口至 @docfabric/kdoc-diff/core，
// 本文件仅作为薄 React 视图适配器。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  attachKdocMermaid,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import { KdocDiffBlockRenderCache } from "../core/blockRenderCache.ts";
import {
  createDiffViewerController,
  outlineToneIndicator,
  type DiffViewerController,
} from "../core/controller.ts";
import type { KdocBlockDiff } from "../core/diff.ts";
import {
  renderSourceDiffHtml,
  type KdocDiffAssetRefs,
  type KdocDiffRenderOptions,
  type KdocDiffResolvedAssets,
} from "../core/diffRender.ts";
import { DIFF_ICON_MARKUP, type DiffIconName } from "../core/icons.ts";
import {
  shouldIgnoreStepShortcut,
  shouldYieldEscapeToExternalOverlay,
} from "../core/keyboardGuards.ts";
import type { DiffPreviewHostInput } from "../core/resourceResolve.ts";
import type {
  KdocDiffInteractionMode,
  KdocDiffMergeChoice,
  KdocDiffMergeDecisions,
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
} from "../core/types.ts";
import type { KdocDiffUiLabels } from "../core/labels.ts";

export type {
  KdocDiffInteractionMode,
  KdocDiffMergeChoice,
  KdocDiffMergeDecisions,
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
};

export interface KdocDiffHeaderExtraView {
  id: string;
  label: string;
  render: () => ReactNode;
}

export interface KdocDiffViewProps {
  left: KdocDiffSideInput;
  right: KdocDiffSideInput;
  /** 交互模式：`"review"`（默认只读对比）或 `"merge"`（逐块保留左侧/采用右侧）。 */
  mode?: KdocDiffInteractionMode;
  /** 受控合并决策表（key 为 `block.anchorId`）。 */
  decisions?: KdocDiffMergeDecisions;
  /** 用户切换某块或批量合并决策时的回调。 */
  onDecisionChange?: (
    decisions: KdocDiffMergeDecisions,
    change: { anchorId: string; choice: KdocDiffMergeChoice },
  ) => void;
  emptyCopy?: string;
  /** 默认视图模式，默认 "unified"。 */
  defaultViewMode?: KdocDiffViewMode;
  /** 受控视图模式（支持扩展视图 id）。 */
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  /** 是否开启阶段 2 局部窗口相似度二次配对，默认 true。 */
  enableSimilarityMatch?: boolean;
  /** 是否默认折叠未变更上下文块，默认 true。 */
  collapseUnchanged?: boolean;
  /** 宿主扩展视图标签（如 RevisionReview 的「只读全文」）。 */
  headerExtraViews?: readonly KdocDiffHeaderExtraView[];
  /** 全屏模式："internal"（组件内置浮层）或 "controlled"（交由宿主如 zenMode 控制）。 */
  fullscreenMode?: "internal" | "controlled";
  /** 受控全屏态。 */
  isFullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  /** 统一外部资源适配器（外部系统首选；缺省支持外部图片 URL / Base64 直显）。 */
  resourceAdapter?: KdocResourceAdapter | null;
  /** 图片来源模式（缺省优先取 resourceAdapter.imageSourceMode，未提供适配器时支持外部直显）。 */
  imageSourceMode?: KdocImageSourceMode;
  /** 仅放行回环地址（127.0.0.1 / [::1] / localhost）的 http:// 图片地址，默认 false。 */
  allowLoopbackHttp?: boolean;
  /** 显式放行的自定义图片协议白名单（如 ["mygo"]）；仍严格拦截 javascript:/vbscript:/file:。 */
  allowedImageSchemes?: readonly string[];
  /** 兼容旧版宿主资源解析服务（支持 KdocPreviewHost 或 KdocPreviewHostRef）。 */
  previewHost?: DiffPreviewHostInput;
  /** 可选自定义异步资源解析器（与 resourceAdapter / previewHost 可单独或配合使用）。 */
  resolveAssets?: (refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>;
  /** 外部深链高亮块 ID。 */
  highlightedBlockId?: string | null;
  /** 可选界面语言（"zh" | "en"，缺省沿用 previewHost.locale 或中文兜底）。 */
  locale?: string;
  /** 主题模式（"light" | "dark" | "auto"）。 */
  theme?: KdocDiffTheme;
  /** HTML 输入降级回填告警回调。 */
  onImportWarnings?: (
    side: "left" | "right",
    warnings: readonly KdocHtmlImportWarning[],
  ) => void;
  className?: string;
}

function DiffIcon({ name, size = 14 }: { name: DiffIconName; size?: number }) {
  return (
    <span
      className="kdoc-diff-icon"
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={DIFF_ICON_MARKUP[name]}
    />
  );
}

export function KdocDiffView(props: KdocDiffViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);
  const controllerRef =
    useRef<DiffViewerController<KdocDiffHeaderExtraView> | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createDiffViewerController<KdocDiffHeaderExtraView>(
      props,
      {
        autoSideEffects: false,
        initialWidth: typeof window !== "undefined" ? window.innerWidth : 1280,
      },
    );
  }
  const controller = controllerRef.current;

  // 渲染期纯同步输入/衍生视图模型（无副作用、无订阅者广播）
  controller.syncOptions(props);

  const subscribe = useCallback(
    (onStoreChange: () => void) => controller.subscribe(() => onStoreChange()),
    [controller],
  );
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller]);
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // 仅在规范化警告实例变化时触发导入告警（避免内联回调重渲重复触发）
  useEffect(() => {
    controller.flushImportWarnings();
  }, [controller, snap.normalizedLeft.warnings, snap.normalizedRight.warnings]);

  // 异步解析资源（完整依赖键 + StrictMode 安全清理）
  useEffect(() => {
    controller.syncAssets();
    return () => {
      controller.abortAssets();
    };
  }, [
    controller,
    snap.effectiveLocale,
    snap.normalizedLeft.blocks,
    snap.normalizedRight.blocks,
    props.previewHost,
    props.resolveAssets,
    props.resourceAdapter,
  ]);

  // 容器宽度监听（用于 <768px 自动退化为融合视图与 1040px 全屏提示）
  useEffect(() => {
    const el = rootRef.current;
    const doc =
      el?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const win =
      doc?.defaultView ?? (typeof window !== "undefined" ? window : null);

    const measure = () => {
      const rectWidth = el?.getBoundingClientRect().width ?? 0;
      const winWidth = win ? win.innerWidth : 1280;
      controller.setContainerWidth(rectWidth > 0 ? rectWidth : winWidth);
    };
    measure();

    let observer: ResizeObserver | null = null;
    const ResizeObserverCtor =
      (win as unknown as { ResizeObserver?: typeof ResizeObserver } | null)
        ?.ResizeObserver ??
      (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (el && ResizeObserverCtor) {
      observer = new ResizeObserverCtor((entries) => {
        const entryWidth = entries[0]?.contentRect?.width ?? 0;
        if (entryWidth > 0) {
          controller.setContainerWidth(entryWidth);
        } else {
          measure();
        }
      });
      observer.observe(el);
    }
    win?.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      win?.removeEventListener("resize", measure);
    };
  }, [controller, snap.resolvedFullscreen]);

  const scrollToAnchor = useCallback((anchorId: string) => {
    const root = rootRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(
      `[data-diff-anchor="${anchorId}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const scheduleScrollIfNeeded = useCallback(
    (anchorId?: string) => {
      if (!anchorId) return;
      const doc = rootRef.current?.ownerDocument;
      const win =
        doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
      const schedule =
        win && typeof win.requestAnimationFrame === "function"
          ? win.requestAnimationFrame.bind(win)
          : typeof requestAnimationFrame === "function"
            ? requestAnimationFrame
            : (fn: () => void) => setTimeout(fn, 0);
      schedule(() => scrollToAnchor(anchorId));
    },
    [scrollToAnchor],
  );

  // Esc 分层退出全屏并恢复焦点至全屏触发按钮
  useEffect(() => {
    if (!snap.resolvedFullscreen) return;
    const root = rootRef.current;
    const doc =
      root?.ownerDocument ??
      (typeof document !== "undefined" ? document : null);
    const win =
      doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!win) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (shouldYieldEscapeToExternalOverlay(rootRef.current, doc)) return;
      event.preventDefault();
      event.stopPropagation();
      controller.setFullscreen(false);
      const raf =
        typeof win.requestAnimationFrame === "function"
          ? win.requestAnimationFrame.bind(win)
          : typeof requestAnimationFrame === "function"
            ? requestAnimationFrame
            : (fn: () => void) => setTimeout(fn, 0);
      raf(() => {
        fullscreenBtnRef.current?.focus();
      });
    };
    win.addEventListener("keydown", onKeyDown, true);
    return () => win.removeEventListener("keydown", onKeyDown, true);
  }, [controller, snap.resolvedFullscreen]);

  // 全局 j/k 步进快捷键（含 Shadow DOM 焦点与外部弹窗守卫）
  const changedIds = snap.diffResult.changedBlockIds;
  useEffect(() => {
    const root = rootRef.current;
    const doc =
      root?.ownerDocument ??
      (typeof document !== "undefined" ? document : null);
    const win =
      doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!win) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreStepShortcut(event, rootRef.current, doc)) return;
      if (changedIds.length === 0) return;
      event.preventDefault();
      const change = controller.stepChange(event.key === "j" ? 1 : -1);
      if (change.kind === "focus") {
        scheduleScrollIfNeeded(change.scrollAnchorId);
      }
    };
    win.addEventListener("keydown", onKeyDown);
    return () => win.removeEventListener("keydown", onKeyDown);
  }, [changedIds.length, controller, scheduleScrollIfNeeded]);

  // Mermaid 水合
  useEffect(
    () => attachKdocMermaid(rootRef.current),
    [
      snap.diffResult,
      snap.activeExtraView,
      snap.effectiveViewMode,
      snap.expandedContextGroups,
      snap.renderOptions,
    ],
  );

  // 正文事件委托
  const handleDiffBodyClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!target || typeof (target as HTMLElement).closest !== "function") {
        return;
      }
      const el = target as HTMLElement;

      const tableFoldBtn = el.closest<HTMLElement>(
        "[data-diff-expand-table-rows]",
      );
      if (tableFoldBtn) {
        const id = tableFoldBtn.getAttribute("data-diff-expand-table-rows");
        if (id) controller.expandTableRows(id);
        return;
      }

      const codeFoldBtn = el.closest<HTMLElement>(
        "[data-diff-expand-code-lines]",
      );
      if (codeFoldBtn) {
        const id = codeFoldBtn.getAttribute("data-diff-expand-code-lines");
        if (id) controller.expandCodeLines(id);
        return;
      }

      const sourceHunkBtn = el.closest<HTMLElement>(
        "[data-diff-expand-source-hunk]",
      );
      if (sourceHunkBtn) {
        const id = sourceHunkBtn.getAttribute("data-diff-expand-source-hunk");
        if (id) controller.expandSourceHunk(id);
        return;
      }

      const tabBtn = el.closest<HTMLElement>("[data-diff-tab-index]");
      if (tabBtn) {
        const blockAnchor = tabBtn.getAttribute("data-diff-tabs-block");
        const tabIdx = Number(tabBtn.getAttribute("data-diff-tab-index"));
        if (blockAnchor && Number.isInteger(tabIdx)) {
          controller.selectTab(blockAnchor, tabIdx);
        }
        return;
      }

      const tabExpandAllBtn = el.closest<HTMLElement>(
        "[data-diff-tabs-expand-all]",
      );
      if (tabExpandAllBtn) {
        const blockAnchor = tabExpandAllBtn.getAttribute(
          "data-diff-tabs-expand-all",
        );
        if (blockAnchor) controller.toggleExpandAllTabs(blockAnchor);
        return;
      }

      const snippetToggleBtn = el.closest<HTMLElement>(
        "[data-diff-toggle-snippet]",
      );
      if (snippetToggleBtn) {
        const blockAnchor = snippetToggleBtn.getAttribute(
          "data-diff-toggle-snippet",
        );
        if (blockAnchor) controller.toggleSnippet(blockAnchor);
      }
    },
    [controller],
  );

  const {
    mode,
    decisions,
    mergeStats,
    labels,
    normalizedLeft,
    normalizedRight,
    diffResult,
    sourceDiff,
    activeViewId,
    activeExtraView,
    isControlledFullscreen,
    resolvedFullscreen,
    effectiveViewMode,
    showNarrowSplitFallback,
    showCompactSplitHint,
    hasCollapsibleContext,
    isWideTocDock,
    stepperDisplayIndex,
    expandAllContext,
    expandedContextGroups,
    expandedSourceHunks,
    outlineOpen,
    focusedAnchorId,
    renderOptions,
  } = snap;

  const renderOutlinePanel = () => (
    <nav
      className="kdoc-diff-toc-nav"
      aria-label={labels.outlineNavLabel}
      data-diff-outline-panel=""
    >
      <div className="kdoc-diff-toc-head">
        <span className="kdoc-diff-toc-title">{labels.outlineTitle}</span>
        <button
          type="button"
          className="kdoc-diff-btn"
          data-variant="ghost"
          data-size="icon-xs"
          aria-label={labels.outlineCloseAria}
          data-diff-outline-close=""
          onClick={() => controller.setOutlineOpen(false)}
        >
          <DiffIcon name="close" size={14} />
        </button>
      </div>
      {diffResult.outline.length === 0 ? (
        <p className="kdoc-diff-toc-empty">{labels.outlineEmpty}</p>
      ) : (
        <ul className="kdoc-diff-toc-list">
          {diffResult.outline.map((item) => {
            const indicator = outlineToneIndicator(item);
            const isActive = focusedAnchorId === item.blockAnchorId;
            return (
              <li
                key={item.id}
                className={`kdoc-diff-toc-li kdoc-diff-toc-level-${item.level}`}
              >
                <button
                  type="button"
                  data-variant="ghost"
                  data-size="xs"
                  data-diff-toc-anchor={item.blockAnchorId}
                  aria-current={isActive ? "location" : undefined}
                  className={`kdoc-diff-btn kdoc-diff-toc-item${
                    isActive ? " is-active" : ""
                  }`}
                  onClick={() => {
                    const change = controller.selectTocAnchor(
                      item.blockAnchorId,
                      item.collapseGroupId,
                    );
                    if (change.kind === "focus") {
                      scheduleScrollIfNeeded(change.scrollAnchorId);
                    }
                  }}
                >
                  <span className="kdoc-diff-toc-text">{item.text}</span>
                  {item.hasChanges && (
                    <span
                      className="kdoc-diff-stat-badge kdoc-diff-toc-badge"
                      data-variant={
                        item.dominantChange === "removed"
                          ? "destructive"
                          : item.dominantChange === "added"
                            ? "success"
                            : "warning"
                      }
                    >
                      {indicator}
                      {item.changeCount}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );

  const sourceHtmlObj = useMemo(() => {
    if (!sourceDiff) return null;
    return { __html: renderSourceDiffHtml(sourceDiff, expandedSourceHunks) };
  }, [expandedSourceHunks, sourceDiff]);

  const rootClassName = [
    "kdoc-diff",
    resolvedFullscreen && !isControlledFullscreen ? "kdoc-diff-fullscreen" : "",
    resolvedFullscreen && isControlledFullscreen
      ? "kdoc-diff-host-fullscreen"
      : "",
    props.className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rootRef}
      className={rootClassName}
      data-kdoc-diff=""
      data-diff-mode={mode}
      data-view-mode={effectiveViewMode}
      data-fullscreen={resolvedFullscreen ? "true" : "false"}
      {...(props.theme ? { "data-kdoc-diff-theme": props.theme } : {})}
      role={
        resolvedFullscreen && !isControlledFullscreen ? "dialog" : undefined
      }
      aria-modal={
        resolvedFullscreen && !isControlledFullscreen ? "true" : undefined
      }
      aria-label={
        resolvedFullscreen && !isControlledFullscreen
          ? labels.fullscreenDialogAria
          : undefined
      }
    >
      {/* 吸顶控制栏 */}
      <div
        className="kdoc-diff-toolbar"
        role="toolbar"
        aria-label={labels.toolbarLabel}
      >
        <div className="kdoc-diff-toolbar-row">
          <div className="kdoc-diff-versions">
            <span className="kdoc-diff-version-label">
              {normalizedLeft.label}
            </span>
            <span className="kdoc-diff-version-arrow" aria-hidden="true">
              →
            </span>
            <span className="kdoc-diff-version-label">
              {normalizedRight.label}
            </span>
          </div>

          <div
            className="kdoc-diff-view-tabs"
            role="tablist"
            aria-label={labels.viewTabsLabel}
          >
            <button
              type="button"
              className="kdoc-diff-btn"
              data-variant={activeViewId === "unified" ? "secondary" : "ghost"}
              data-size="xs"
              role="tab"
              aria-selected={activeViewId === "unified"}
              data-diff-view-tab="unified"
              onClick={() => controller.setViewMode("unified")}
            >
              <DiffIcon name="view_list" size={14} />
              {labels.unifiedView}
            </button>
            <button
              type="button"
              className="kdoc-diff-btn"
              data-variant={activeViewId === "split" ? "secondary" : "ghost"}
              data-size="xs"
              role="tab"
              aria-selected={activeViewId === "split"}
              data-diff-view-tab="split"
              onClick={() => controller.setViewMode("split")}
            >
              <DiffIcon name="compare_arrows" size={14} />
              {labels.splitView}
            </button>
            <button
              type="button"
              className="kdoc-diff-btn"
              data-variant={activeViewId === "source" ? "secondary" : "ghost"}
              data-size="xs"
              role="tab"
              aria-selected={activeViewId === "source"}
              data-diff-view-tab="source"
              onClick={() => controller.setViewMode("source")}
            >
              <DiffIcon name="code" size={14} />
              {labels.sourceView}
            </button>
            {props.headerExtraViews?.map((extra) => (
              <button
                key={extra.id}
                type="button"
                className="kdoc-diff-btn"
                data-variant={activeViewId === extra.id ? "secondary" : "ghost"}
                data-size="xs"
                role="tab"
                aria-selected={activeViewId === extra.id}
                data-diff-view-tab={extra.id}
                onClick={() => controller.setViewMode(extra.id)}
              >
                <DiffIcon name="article" size={14} />
                {extra.label}
              </button>
            ))}
          </div>
        </div>

        <div className="kdoc-diff-toolbar-row">
          <div className="kdoc-diff-stats" aria-label={labels.statsLabel}>
            {changedIds.length === 0 ? (
              <span
                className="kdoc-diff-stat-badge"
                data-variant="outline"
                data-diff-stat="empty"
              >
                {labels.zeroChanges}
              </span>
            ) : (
              <>
                {diffResult.stats.added > 0 && (
                  <span
                    className="kdoc-diff-stat-badge"
                    data-variant="success"
                    data-diff-stat="added"
                  >
                    {labels.addedCount(diffResult.stats.added)}
                  </span>
                )}
                {diffResult.stats.modified > 0 && (
                  <span
                    className="kdoc-diff-stat-badge"
                    data-variant="warning"
                    data-diff-stat="modified"
                  >
                    {labels.modifiedCount(diffResult.stats.modified)}
                  </span>
                )}
                {diffResult.stats.moved > 0 && (
                  <span
                    className="kdoc-diff-stat-badge"
                    data-variant="info"
                    data-diff-stat="moved"
                  >
                    {labels.movedCount(diffResult.stats.moved)}
                  </span>
                )}
                {diffResult.stats.removed > 0 && (
                  <span
                    className="kdoc-diff-stat-badge"
                    data-variant="destructive"
                    data-diff-stat="removed"
                  >
                    {labels.removedCount(diffResult.stats.removed)}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="kdoc-diff-actions">
            {mode === "merge" &&
              changedIds.length > 0 &&
              !activeExtraView &&
              activeViewId !== "source" && (
                <div
                  className="kdoc-diff-merge-bulk"
                  role="group"
                  aria-label={labels.mergeToolbarLabel}
                  data-diff-merge-toolbar=""
                >
                  <span
                    className="kdoc-diff-stat-badge"
                    data-variant={
                      mergeStats.undecidedCount === 0 ? "success" : "outline"
                    }
                    aria-live="polite"
                    data-diff-merge-progress=""
                  >
                    {labels.mergeProgress(
                      mergeStats.leftCount + mergeStats.rightCount,
                      mergeStats.total,
                    )}
                  </span>
                  <button
                    type="button"
                    className="kdoc-diff-btn"
                    data-variant="outline"
                    data-size="xs"
                    data-diff-merge-all="left"
                    onClick={() => controller.setAllMergeDecisions("left")}
                  >
                    {labels.mergeKeepAllLeft}
                  </button>
                  <button
                    type="button"
                    className="kdoc-diff-btn"
                    data-variant="outline"
                    data-size="xs"
                    data-diff-merge-all="right"
                    onClick={() => controller.setAllMergeDecisions("right")}
                  >
                    {labels.mergeAcceptAllRight}
                  </button>
                </div>
              )}

            {!activeExtraView && hasCollapsibleContext && (
              <button
                type="button"
                className="kdoc-diff-btn"
                data-variant="outline"
                data-size="xs"
                data-diff-toggle-collapse=""
                aria-pressed={expandAllContext}
                onClick={() => controller.toggleAllContext()}
              >
                <DiffIcon name="unfold_more" size={14} />
                {expandAllContext ? labels.collapseUnchanged : labels.expandAll}
              </button>
            )}

            {!activeExtraView && activeViewId !== "source" && (
              <div
                className="kdoc-diff-stepper"
                role="group"
                aria-label={labels.stepperLabel}
              >
                <button
                  type="button"
                  className="kdoc-diff-btn"
                  data-variant="outline"
                  data-size="xs"
                  data-diff-step="prev"
                  aria-label={labels.prevChangeAria}
                  disabled={changedIds.length === 0}
                  onClick={() => {
                    const change = controller.stepChange(-1);
                    if (change.kind === "focus") {
                      scheduleScrollIfNeeded(change.scrollAnchorId);
                    }
                  }}
                >
                  <DiffIcon name="arrow_upward" size={13} />
                  {labels.prevChange}
                </button>
                <span
                  className="kdoc-diff-stepper-count"
                  aria-live="polite"
                  data-diff-step-counter=""
                >
                  {stepperDisplayIndex} / {changedIds.length}
                </span>
                <button
                  type="button"
                  className="kdoc-diff-btn"
                  data-variant="outline"
                  data-size="xs"
                  data-diff-step="next"
                  aria-label={labels.nextChangeAria}
                  disabled={changedIds.length === 0}
                  onClick={() => {
                    const change = controller.stepChange(1);
                    if (change.kind === "focus") {
                      scheduleScrollIfNeeded(change.scrollAnchorId);
                    }
                  }}
                >
                  {labels.nextChange}
                  <DiffIcon name="arrow_downward" size={13} />
                </button>
              </div>
            )}

            {!activeExtraView && activeViewId !== "source" && (
              <button
                type="button"
                className="kdoc-diff-btn"
                data-variant={outlineOpen ? "secondary" : "outline"}
                data-size="xs"
                data-diff-outline-toggle=""
                aria-expanded={outlineOpen}
                onClick={() => controller.toggleOutline()}
              >
                <DiffIcon name="panel_left" size={14} />
                {labels.outlineToggle}
                {diffResult.outline.length > 0 && (
                  <span className="kdoc-diff-outline-count">
                    ({diffResult.outline.length})
                  </span>
                )}
              </button>
            )}

            <button
              ref={fullscreenBtnRef}
              type="button"
              className="kdoc-diff-btn"
              data-variant={
                resolvedFullscreen
                  ? "secondary"
                  : showCompactSplitHint
                    ? "default"
                    : "outline"
              }
              data-size="xs"
              data-diff-fullscreen-toggle=""
              aria-pressed={resolvedFullscreen}
              onClick={() => controller.toggleFullscreen()}
            >
              <DiffIcon
                name={resolvedFullscreen ? "close" : "open_in_full"}
                size={14}
              />
              {resolvedFullscreen
                ? labels.fullscreenExit
                : labels.fullscreenEnter}
            </button>
          </div>
        </div>

        {/* 窄/弹层大纲浮层 */}
        {outlineOpen && !isWideTocDock && !activeExtraView && (
          <div className="kdoc-diff-toc-popover">{renderOutlinePanel()}</div>
        )}
      </div>

      {/* 响应式提示条 */}
      {showNarrowSplitFallback && (
        <div
          className="kdoc-diff-notice"
          role="status"
          data-diff-narrow-fallback=""
        >
          <DiffIcon name="info" size={15} />
          <span>{labels.narrowSplitFallback}</span>
        </div>
      )}
      {showCompactSplitHint && (
        <div
          className="kdoc-diff-notice"
          role="status"
          data-diff-compact-hint=""
        >
          <DiffIcon name="info" size={15} />
          <span>{labels.compactSplitHint}</span>
        </div>
      )}

      {/* 主体区：可选左侧停靠目录 + 差异内容 */}
      <div className="kdoc-diff-workspace">
        {outlineOpen && isWideTocDock && !activeExtraView && (
          <aside
            className="kdoc-diff-toc-sidebar"
            aria-label={labels.tocSidebarAria}
          >
            {renderOutlinePanel()}
          </aside>
        )}

        <div
          className="kdoc-diff-body kdoc-body"
          role="region"
          tabIndex={0}
          aria-label={labels.diffBodyRegionAria}
          onClick={handleDiffBodyClick}
        >
          {activeExtraView ? (
            <div
              className="kdoc-diff-extra-view"
              data-diff-extra-view={activeExtraView.id}
            >
              {activeExtraView.render()}
            </div>
          ) : (
            <>
              {changedIds.length === 0 && (
                <div className="kdoc-diff-empty-banner" role="status">
                  {snap.emptyCopy}
                </div>
              )}

              {effectiveViewMode === "source" && sourceDiff && (
                <div className="kdoc-diff-source-view" data-diff-source-view="">
                  {sourceDiff.truncated && (
                    <div className="kdoc-diff-notice" role="status">
                      <DiffIcon name="info" size={15} />
                      <span>{labels.sourceTruncatedNotice}</span>
                    </div>
                  )}
                  {sourceHtmlObj && (
                    <div dangerouslySetInnerHTML={sourceHtmlObj} />
                  )}
                </div>
              )}

              {effectiveViewMode === "unified" && (
                <div
                  className="kdoc-diff-unified-view"
                  data-diff-unified-view=""
                >
                  {diffResult.segments.map((seg) => {
                    if (
                      seg.kind === "collapsed" &&
                      !expandedContextGroups.has(seg.id)
                    ) {
                      return (
                        <div
                          key={seg.id}
                          className="kdoc-diff-context-fold"
                          data-diff-collapse-group={seg.id}
                        >
                          <button
                            type="button"
                            data-variant="ghost"
                            data-size="xs"
                            className="kdoc-diff-btn kdoc-diff-context-fold-btn"
                            data-diff-expand-context={seg.id}
                            onClick={() =>
                              controller.expandContextGroup(seg.id)
                            }
                          >
                            {labels.expandContextBlocks(seg.count)}
                          </button>
                        </div>
                      );
                    }
                    const blocksToRender =
                      seg.kind === "collapsed" ? seg.blocks : [seg.block];
                    return blocksToRender.map((block) => (
                      <MemoUnifiedBlockSlot
                        key={block.anchorId}
                        block={block}
                        isFocused={focusedAnchorId === block.anchorId}
                        options={renderOptions}
                        blockCache={controller.blockCache}
                        mergeMode={mode === "merge"}
                        mergeChoice={decisions[block.anchorId]}
                        labels={labels}
                        onPickMerge={(anchorId, choice) =>
                          controller.setMergeDecision(anchorId, choice)
                        }
                      />
                    ));
                  })}
                </div>
              )}

              {effectiveViewMode === "split" && (
                <div className="kdoc-diff-split-view" data-diff-split-view="">
                  <div className="kdoc-diff-split-header">
                    <div className="kdoc-diff-split-col-title">
                      {normalizedLeft.label}
                    </div>
                    <div className="kdoc-diff-split-col-title">
                      {normalizedRight.label}
                    </div>
                  </div>
                  <div className="kdoc-diff-split-grid">
                    {diffResult.segments.map((seg) => {
                      if (
                        seg.kind === "collapsed" &&
                        !expandedContextGroups.has(seg.id)
                      ) {
                        return (
                          <div
                            key={seg.id}
                            className="kdoc-diff-context-fold kdoc-diff-split-fold-span"
                            data-diff-collapse-group={seg.id}
                          >
                            <button
                              type="button"
                              data-variant="ghost"
                              data-size="xs"
                              className="kdoc-diff-btn kdoc-diff-context-fold-btn"
                              data-diff-expand-context={seg.id}
                              onClick={() =>
                                controller.expandContextGroup(seg.id)
                              }
                            >
                              {labels.expandContextBlocks(seg.count)}
                            </button>
                          </div>
                        );
                      }
                      const blocksToRender =
                        seg.kind === "collapsed" ? seg.blocks : [seg.block];
                      return blocksToRender.map((block) => (
                        <MemoSplitBlockRow
                          key={block.anchorId}
                          block={block}
                          isFocused={focusedAnchorId === block.anchorId}
                          options={renderOptions}
                          missingInSideLabel={labels.missingInSide}
                          blockCache={controller.blockCache}
                          mergeMode={mode === "merge"}
                          mergeChoice={decisions[block.anchorId]}
                          labels={labels}
                          onPickMerge={(anchorId, choice) =>
                            controller.setMergeDecision(anchorId, choice)
                          }
                        />
                      ));
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function BlockMergeBar({
  anchorId,
  choice,
  labels,
  onPick,
}: {
  anchorId: string;
  choice: KdocDiffMergeChoice | undefined;
  labels: KdocDiffUiLabels;
  onPick: (anchorId: string, choice: KdocDiffMergeChoice) => void;
}) {
  const statusText =
    choice === "left"
      ? labels.mergeStatusLeft
      : choice === "right"
        ? labels.mergeStatusRight
        : labels.mergeStatusPending;
  const statusVariant =
    choice === "left" ? "info" : choice === "right" ? "success" : "outline";

  return (
    <div
      className="kdoc-diff-merge-bar"
      role="group"
      aria-label={labels.mergeBlockGroupAria}
      data-diff-merge-bar={anchorId}
      data-diff-merge-choice={choice ?? ""}
    >
      <span
        className="kdoc-diff-stat-badge kdoc-diff-merge-status"
        data-variant={statusVariant}
      >
        {statusText}
      </span>
      <div className="kdoc-diff-merge-btns">
        <button
          type="button"
          className="kdoc-diff-btn"
          data-variant={choice === "left" ? "secondary" : "outline"}
          data-size="xs"
          aria-pressed={choice === "left"}
          aria-label={labels.mergeKeepLeftAria}
          data-diff-merge-anchor={anchorId}
          data-diff-merge-pick="left"
          onClick={() => onPick(anchorId, "left")}
        >
          {labels.mergeKeepLeft}
        </button>
        <button
          type="button"
          className="kdoc-diff-btn"
          data-variant={choice === "right" ? "default" : "outline"}
          data-size="xs"
          aria-pressed={choice === "right"}
          aria-label={labels.mergeAcceptRightAria}
          data-diff-merge-anchor={anchorId}
          data-diff-merge-pick="right"
          onClick={() => onPick(anchorId, "right")}
        >
          {labels.mergeAcceptRight}
        </button>
      </div>
    </div>
  );
}

function UnifiedBlockSlot({
  block,
  isFocused,
  options,
  blockCache,
  mergeMode,
  mergeChoice,
  labels,
  onPickMerge,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
  blockCache: KdocDiffBlockRenderCache;
  mergeMode: boolean;
  mergeChoice: KdocDiffMergeChoice | undefined;
  labels: KdocDiffUiLabels;
  onPickMerge: (anchorId: string, choice: KdocDiffMergeChoice) => void;
}) {
  const htmlObj = useMemo(
    () => ({ __html: blockCache.renderUnified(block, options) }),
    [block, blockCache, options],
  );
  const showMergeBar = mergeMode && block.status !== "unchanged";
  const slotCls = [
    "kdoc-diff-slot",
    isFocused ? "is-diff-focused" : "",
    showMergeBar && mergeChoice === "left" ? "is-merge-left" : "",
    showMergeBar && mergeChoice === "right" ? "is-merge-right" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      data-diff-anchor={block.anchorId}
      className={slotCls}
      {...(showMergeBar ? { "data-diff-merge-state": mergeChoice ?? "" } : {})}
    >
      {showMergeBar && (
        <BlockMergeBar
          anchorId={block.anchorId}
          choice={mergeChoice}
          labels={labels}
          onPick={onPickMerge}
        />
      )}
      <div dangerouslySetInnerHTML={htmlObj} />
    </div>
  );
}

function SplitBlockRow({
  block,
  isFocused,
  options,
  missingInSideLabel,
  blockCache,
  mergeMode,
  mergeChoice,
  labels,
  onPickMerge,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
  missingInSideLabel: string;
  blockCache: KdocDiffBlockRenderCache;
  mergeMode: boolean;
  mergeChoice: KdocDiffMergeChoice | undefined;
  labels: KdocDiffUiLabels;
  onPickMerge: (anchorId: string, choice: KdocDiffMergeChoice) => void;
}) {
  const { leftHtml, rightHtml } = useMemo(() => {
    const rendered = blockCache.renderSplit(block, options);
    return {
      leftHtml: rendered.left === null ? null : { __html: rendered.left },
      rightHtml: rendered.right === null ? null : { __html: rendered.right },
    };
  }, [block, blockCache, options]);

  const showMergeBar = mergeMode && block.status !== "unchanged";
  const rowCls = [
    "kdoc-diff-split-row",
    isFocused ? "is-diff-focused" : "",
    showMergeBar ? "has-merge-bar" : "",
    showMergeBar && mergeChoice === "left" ? "is-merge-left" : "",
    showMergeBar && mergeChoice === "right" ? "is-merge-right" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      data-diff-anchor={block.anchorId}
      className={rowCls}
      {...(showMergeBar ? { "data-diff-merge-state": mergeChoice ?? "" } : {})}
    >
      {showMergeBar && (
        <div className="kdoc-diff-split-merge-span">
          <BlockMergeBar
            anchorId={block.anchorId}
            choice={mergeChoice}
            labels={labels}
            onPick={onPickMerge}
          />
        </div>
      )}
      {leftHtml ? (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-left"
          dangerouslySetInnerHTML={leftHtml}
        />
      ) : (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-empty"
          aria-label={missingInSideLabel}
        >
          <span>{missingInSideLabel}</span>
        </div>
      )}
      {rightHtml ? (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-right"
          dangerouslySetInnerHTML={rightHtml}
        />
      ) : (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-empty"
          aria-label={missingInSideLabel}
        >
          <span>{missingInSideLabel}</span>
        </div>
      )}
    </div>
  );
}

const MemoUnifiedBlockSlot = memo(UnifiedBlockSlot, (prev, next) => {
  return (
    prev.block === next.block &&
    prev.blockCache === next.blockCache &&
    prev.isFocused === next.isFocused &&
    prev.mergeMode === next.mergeMode &&
    prev.mergeChoice === next.mergeChoice &&
    prev.labels === next.labels &&
    prev.blockCache.isBlockOptionsPairEqual(
      prev.block,
      "unified",
      prev.options,
      next.options,
    )
  );
});

const MemoSplitBlockRow = memo(SplitBlockRow, (prev, next) => {
  return (
    prev.block === next.block &&
    prev.blockCache === next.blockCache &&
    prev.isFocused === next.isFocused &&
    prev.mergeMode === next.mergeMode &&
    prev.mergeChoice === next.mergeChoice &&
    prev.labels === next.labels &&
    prev.missingInSideLabel === next.missingInSideLabel &&
    prev.blockCache.isBlockOptionsPairEqual(
      prev.block,
      "split",
      prev.options,
      next.options,
    )
  );
});
