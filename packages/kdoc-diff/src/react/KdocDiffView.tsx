// 独立多视图 KDoc / Tiptap / HTML 文档对比组件（P2-T133）。
// 零编辑器运行时、零外部 UI 组件库、零 Tailwind 运行时依赖；
// 支持融合对比、并排对齐网格、规范 Markdown 源码对比、章节大纲、变更步进、
// 内置/受控全屏、KdocResourceAdapter 与 zh/en 双语。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  attachKdocMermaid,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  buildKdocDocumentDiff,
  type KdocBlockDiff,
  type KdocDiffOutlineItem,
} from "../core/diff.ts";
import {
  renderBlockDiffHtml,
  renderSourceDiffHtml,
  renderSplitSideBlockHtml,
  type KdocDiffAssetRefs,
  type KdocDiffRenderOptions,
  type KdocDiffResolvedAssets,
} from "../core/diffRender.ts";
import { DIFF_ICON_MARKUP, type DiffIconName } from "../core/icons.ts";
import { normalizeDiffInput } from "../core/inputNormalize.ts";
import { buildKdocSourceDiff } from "../core/kdocToMarkdown.ts";
import { kdocDiffUiLabels } from "../core/labels.ts";
import {
  resolveDiffAssets,
  unwrapPreviewHost,
  type DiffPreviewHostInput,
} from "../core/resourceResolve.ts";
import type {
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
} from "../core/types.ts";

export type { KdocDiffSideInput, KdocDiffTheme, KdocDiffViewMode };

export interface KdocDiffHeaderExtraView {
  id: string;
  label: string;
  render: () => ReactNode;
}

export interface KdocDiffViewProps {
  left: KdocDiffSideInput;
  right: KdocDiffSideInput;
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

const NARROW_SPLIT_BREAKPOINT = 768;
const COMPACT_SPLIT_HINT_BREAKPOINT = 1040;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function outlineToneIndicator(item: KdocDiffOutlineItem): string {
  if (!item.hasChanges) return "";
  switch (item.dominantChange) {
    case "added":
      return "+";
    case "removed":
      return "-";
    case "moved":
      return "↕";
    default:
      return "~";
  }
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

export function KdocDiffView({
  left,
  right,
  emptyCopy,
  defaultViewMode = "unified",
  viewMode: controlledViewMode,
  onViewModeChange,
  enableSimilarityMatch = true,
  collapseUnchanged = true,
  headerExtraViews,
  fullscreenMode = "internal",
  isFullscreen: controlledFullscreen,
  onFullscreenChange,
  resourceAdapter,
  imageSourceMode,
  previewHost,
  resolveAssets,
  highlightedBlockId,
  locale,
  theme,
  onImportWarnings,
  className,
}: KdocDiffViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);

  const hostInstance = unwrapPreviewHost(previewHost);
  const effectiveLocale = locale ?? hostInstance?.locale;
  const labels = useMemo(
    () => kdocDiffUiLabels(effectiveLocale),
    [effectiveLocale],
  );
  const resolvedEmptyCopy = emptyCopy ?? labels.emptyCopy;

  const effectiveImageSourceMode: KdocImageSourceMode =
    imageSourceMode ??
    resourceAdapter?.imageSourceMode ??
    (hostInstance ? "asset-only" : "external-allowed");

  const normalizedLeft = useMemo(
    () =>
      normalizeDiffInput(left, {
        side: "left",
        resourceAdapter,
        imageSourceMode: effectiveImageSourceMode,
      }),
    [effectiveImageSourceMode, left, resourceAdapter],
  );

  const normalizedRight = useMemo(
    () =>
      normalizeDiffInput(right, {
        side: "right",
        resourceAdapter,
        imageSourceMode: effectiveImageSourceMode,
      }),
    [effectiveImageSourceMode, resourceAdapter, right],
  );

  useEffect(() => {
    if (normalizedLeft.warnings.length > 0) {
      onImportWarnings?.("left", normalizedLeft.warnings);
    }
  }, [normalizedLeft.warnings, onImportWarnings]);

  useEffect(() => {
    if (normalizedRight.warnings.length > 0) {
      onImportWarnings?.("right", normalizedRight.warnings);
    }
  }, [normalizedRight.warnings, onImportWarnings]);

  const leftBlocks = normalizedLeft.blocks;
  const rightBlocks = normalizedRight.blocks;

  const [internalViewMode, setInternalViewMode] =
    useState<string>(defaultViewMode);
  const activeViewId = controlledViewMode ?? internalViewMode;

  const setViewId = useCallback(
    (nextMode: string) => {
      if (controlledViewMode === undefined) {
        setInternalViewMode(nextMode);
      }
      onViewModeChange?.(nextMode);
    },
    [controlledViewMode, onViewModeChange],
  );

  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const useControlledFullscreen =
    fullscreenMode === "controlled" || controlledFullscreen !== undefined;
  const resolvedFullscreen = useControlledFullscreen
    ? Boolean(controlledFullscreen)
    : internalFullscreen;

  const toggleFullscreen = useCallback(() => {
    const next = !resolvedFullscreen;
    if (!useControlledFullscreen) {
      setInternalFullscreen(next);
    }
    onFullscreenChange?.(next);
  }, [onFullscreenChange, resolvedFullscreen, useControlledFullscreen]);

  // 折叠与局部展开状态
  const [expandAllContext, setExpandAllContext] = useState(!collapseUnchanged);
  useEffect(() => {
    setExpandAllContext(!collapseUnchanged);
  }, [collapseUnchanged]);

  const [expandedContextGroups, setExpandedContextGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedTableRowGroups, setExpandedTableRowGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedCodeLineGroups, setExpandedCodeLineGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedSourceHunks, setExpandedSourceHunks] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedTabs, setSelectedTabs] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [expandedAllTabs, setExpandedAllTabs] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedSnippets, setExpandedSnippets] = useState<Set<string>>(
    () => new Set(),
  );

  // 当两侧文档输入变化时重置局部交互状态
  useEffect(() => {
    setExpandedContextGroups(new Set());
    setExpandedTableRowGroups(new Set());
    setExpandedCodeLineGroups(new Set());
    setExpandedSourceHunks(new Set());
    setSelectedTabs(new Map());
    setExpandedAllTabs(new Set());
    setExpandedSnippets(new Set());
  }, [leftBlocks, rightBlocks]);

  // 大纲、步进器与焦点高亮状态
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [activeChangeIndex, setActiveChangeIndex] = useState(-1);
  const [focusedAnchorId, setFocusedAnchorId] = useState<string | null>(null);

  // 容器宽度监听（用于 <768px 自动退化为融合视图与 1040px 全屏提示）
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );

  useEffect(() => {
    const el = rootRef.current;
    const measure = () => {
      const rectWidth = el?.getBoundingClientRect().width ?? 0;
      const winWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
      setContainerWidth(rectWidth > 0 ? rectWidth : winWidth);
    };
    measure();

    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect?.width ?? 0;
        if (entryWidth > 0) {
          setContainerWidth(entryWidth);
        } else {
          measure();
        }
      });
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [resolvedFullscreen]);

  // 异步解析两侧图片 / 附件 / 片段 / 文档标题
  const [resolvedAssets, setResolvedAssets] = useState<KdocDiffResolvedAssets>(
    {},
  );

  useEffect(() => {
    const controller = new AbortController();
    let releaseHandle = () => {};

    const run = async () => {
      const result = await resolveDiffAssets(leftBlocks, rightBlocks, {
        resourceAdapter,
        previewHost,
        resolveAssets,
        locale: effectiveLocale,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        result.release();
        return;
      }
      releaseHandle = result.release;
      setResolvedAssets(result.assets);
    };

    void run();
    return () => {
      controller.abort();
      releaseHandle();
    };
  }, [
    effectiveLocale,
    leftBlocks,
    previewHost,
    resolveAssets,
    resourceAdapter,
    rightBlocks,
  ]);

  // 结构化差异模型
  const diffResult = useMemo(
    () =>
      buildKdocDocumentDiff(leftBlocks, rightBlocks, {
        enableSimilarityMatch,
        collapseUnchanged: !expandAllContext,
      }),
    [enableSimilarityMatch, expandAllContext, leftBlocks, rightBlocks],
  );

  // 源码 Git Diff 模型（按需或切换时计算）
  const sourceDiff = useMemo(() => {
    if (activeViewId !== "source") return null;
    return buildKdocSourceDiff(leftBlocks, rightBlocks, {
      collapseUnchanged: !expandAllContext,
      locale: effectiveLocale,
    });
  }, [
    activeViewId,
    effectiveLocale,
    expandAllContext,
    leftBlocks,
    rightBlocks,
  ]);

  // 同步外部深链高亮块
  useEffect(() => {
    if (!highlightedBlockId) return;
    const match = diffResult.blocks.find(
      (b) =>
        b.blockId === highlightedBlockId || b.anchorId === highlightedBlockId,
    );
    if (!match) return;
    if (match.collapseGroupId) {
      setExpandedContextGroups((prev) => {
        const next = new Set(prev);
        next.add(match.collapseGroupId!);
        return next;
      });
    }
    setFocusedAnchorId(match.anchorId);
    const idx = diffResult.changedBlockIds.indexOf(match.anchorId);
    if (idx !== -1) setActiveChangeIndex(idx);
  }, [diffResult.blocks, diffResult.changedBlockIds, highlightedBlockId]);

  const changedIds = diffResult.changedBlockIds;

  useEffect(() => {
    if (changedIds.length === 0) {
      setActiveChangeIndex(-1);
    } else if (activeChangeIndex >= changedIds.length) {
      setActiveChangeIndex(changedIds.length - 1);
    }
  }, [activeChangeIndex, changedIds.length]);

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

  const focusAnchor = useCallback(
    (anchorId: string, collapseGroupId?: string) => {
      if (collapseGroupId) {
        setExpandedContextGroups((prev) => {
          if (prev.has(collapseGroupId)) return prev;
          const next = new Set(prev);
          next.add(collapseGroupId);
          return next;
        });
      }
      setFocusedAnchorId(anchorId);
      const changeIdx = changedIds.indexOf(anchorId);
      if (changeIdx !== -1) {
        setActiveChangeIndex(changeIdx);
      }
      requestAnimationFrame(() => scrollToAnchor(anchorId));
    },
    [changedIds, scrollToAnchor],
  );

  const stepChange = useCallback(
    (delta: 1 | -1) => {
      if (changedIds.length === 0) return;
      const nextIdx =
        activeChangeIndex === -1
          ? delta === 1
            ? 0
            : changedIds.length - 1
          : (activeChangeIndex + delta + changedIds.length) % changedIds.length;
      const targetAnchorId = changedIds[nextIdx];
      const block = diffResult.blocks.find(
        (b) => b.anchorId === targetAnchorId,
      );
      setActiveChangeIndex(nextIdx);
      focusAnchor(targetAnchorId, block?.collapseGroupId);
    },
    [activeChangeIndex, changedIds, diffResult.blocks, focusAnchor],
  );

  // Esc 分层退出全屏并恢复焦点至全屏触发按钮
  useEffect(() => {
    if (!resolvedFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const root = rootRef.current;
      const openOverlays = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], [data-state="open"][data-slot="sheet-content"], [data-state="open"][data-slot="select-content"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"]',
        ),
      );
      if (
        openOverlays.some(
          (el) =>
            el !== root &&
            (!root || (!el.contains(root) && !root.contains(el))),
        )
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!useControlledFullscreen) {
        setInternalFullscreen(false);
      }
      onFullscreenChange?.(false);
      requestAnimationFrame(() => {
        fullscreenBtnRef.current?.focus();
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onFullscreenChange, resolvedFullscreen, useControlledFullscreen]);

  // 全局 j/k 步进快捷键（表单/可编辑焦点或上层独立弹窗内不拦截）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key !== "j" && event.key !== "k") return;
      const composedTarget =
        typeof event.composedPath === "function"
          ? event.composedPath()[0]
          : event.target;
      if (
        isEditableElement(composedTarget) ||
        isEditableElement(event.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }
      const openDialogs = Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
      );
      const root = rootRef.current;
      if (
        root &&
        openDialogs.some((dlg) => dlg !== root && !dlg.contains(root))
      ) {
        return;
      }
      if (changedIds.length === 0) return;
      event.preventDefault();
      stepChange(event.key === "j" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [changedIds.length, stepChange]);

  const activeExtraView = useMemo(
    () => headerExtraViews?.find((v) => v.id === activeViewId) ?? null,
    [activeViewId, headerExtraViews],
  );

  const isNarrowViewport =
    !resolvedFullscreen && containerWidth < NARROW_SPLIT_BREAKPOINT;
  const effectiveViewMode: string = activeExtraView
    ? activeExtraView.id
    : activeViewId === "split" && isNarrowViewport
      ? "unified"
      : activeViewId;

  const showNarrowSplitFallback =
    !activeExtraView && activeViewId === "split" && isNarrowViewport;
  const showCompactSplitHint =
    !activeExtraView &&
    activeViewId === "split" &&
    !resolvedFullscreen &&
    containerWidth >= NARROW_SPLIT_BREAKPOINT &&
    containerWidth < COMPACT_SPLIT_HINT_BREAKPOINT;

  const renderOptions = useMemo<KdocDiffRenderOptions>(
    () => ({
      expandedTableRowGroups,
      expandedCodeLineGroups,
      selectedTabs,
      expandedAllTabs,
      expandedSnippets,
      resolvedAssets,
      resourceAdapter,
      imageSourceMode: effectiveImageSourceMode,
      locale: effectiveLocale,
    }),
    [
      effectiveImageSourceMode,
      effectiveLocale,
      expandedAllTabs,
      expandedCodeLineGroups,
      expandedSnippets,
      expandedTableRowGroups,
      resolvedAssets,
      resourceAdapter,
      selectedTabs,
    ],
  );

  useEffect(
    () => attachKdocMermaid(rootRef.current),
    [
      diffResult,
      activeExtraView,
      activeViewId,
      expandedContextGroups,
      renderOptions,
    ],
  );

  const handleDiffBodyClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;

      const tableFoldBtn = target.closest<HTMLElement>(
        "[data-diff-expand-table-rows]",
      );
      if (tableFoldBtn) {
        const id = tableFoldBtn.getAttribute("data-diff-expand-table-rows");
        if (id) {
          setExpandedTableRowGroups((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const codeFoldBtn = target.closest<HTMLElement>(
        "[data-diff-expand-code-lines]",
      );
      if (codeFoldBtn) {
        const id = codeFoldBtn.getAttribute("data-diff-expand-code-lines");
        if (id) {
          setExpandedCodeLineGroups((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const sourceHunkBtn = target.closest<HTMLElement>(
        "[data-diff-expand-source-hunk]",
      );
      if (sourceHunkBtn) {
        const id = sourceHunkBtn.getAttribute("data-diff-expand-source-hunk");
        if (id) {
          setExpandedSourceHunks((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const tabBtn = target.closest<HTMLElement>("[data-diff-tab-index]");
      if (tabBtn) {
        const blockAnchor = tabBtn.getAttribute("data-diff-tabs-block");
        const tabIdx = Number(tabBtn.getAttribute("data-diff-tab-index"));
        if (blockAnchor && Number.isInteger(tabIdx)) {
          setSelectedTabs((prev) => {
            const next = new Map(prev);
            next.set(blockAnchor, tabIdx);
            return next;
          });
        }
        return;
      }

      const tabExpandAllBtn = target.closest<HTMLElement>(
        "[data-diff-tabs-expand-all]",
      );
      if (tabExpandAllBtn) {
        const blockAnchor = tabExpandAllBtn.getAttribute(
          "data-diff-tabs-expand-all",
        );
        if (blockAnchor) {
          setExpandedAllTabs((prev) => {
            const next = new Set(prev);
            if (next.has(blockAnchor)) next.delete(blockAnchor);
            else next.add(blockAnchor);
            return next;
          });
        }
        return;
      }

      const snippetToggleBtn = target.closest<HTMLElement>(
        "[data-diff-toggle-snippet]",
      );
      if (snippetToggleBtn) {
        const blockAnchor = snippetToggleBtn.getAttribute(
          "data-diff-toggle-snippet",
        );
        if (blockAnchor) {
          setExpandedSnippets((prev) => {
            const next = new Set(prev);
            if (next.has(blockAnchor)) next.delete(blockAnchor);
            else next.add(blockAnchor);
            return next;
          });
        }
      }
    },
    [],
  );

  const toggleAllContext = useCallback(() => {
    setExpandAllContext((prev) => {
      const next = !prev;
      if (!next) {
        setExpandedContextGroups(new Set());
      }
      return next;
    });
  }, []);

  const expandContextGroup = useCallback((groupId: string) => {
    setExpandedContextGroups((prev) => {
      const next = new Set(prev);
      next.add(groupId);
      return next;
    });
  }, []);

  const hasCollapsibleContext =
    diffResult.stats.collapsedBlocks > 0 || expandAllContext;

  const isWideTocDock =
    resolvedFullscreen || containerWidth >= COMPACT_SPLIT_HINT_BREAKPOINT;

  const stepperDisplayIndex =
    changedIds.length === 0 ? 0 : Math.max(0, activeChangeIndex + 1);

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
          onClick={() => setOutlineOpen(false)}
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
                    focusAnchor(item.blockAnchorId, item.collapseGroupId);
                    if (!isWideTocDock) setOutlineOpen(false);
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
    resolvedFullscreen && !useControlledFullscreen
      ? "kdoc-diff-fullscreen"
      : "",
    resolvedFullscreen && useControlledFullscreen
      ? "kdoc-diff-host-fullscreen"
      : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rootRef}
      className={rootClassName}
      data-kdoc-diff=""
      data-view-mode={effectiveViewMode}
      data-fullscreen={resolvedFullscreen ? "true" : "false"}
      {...(theme ? { "data-kdoc-diff-theme": theme } : {})}
      role={
        resolvedFullscreen && !useControlledFullscreen ? "dialog" : undefined
      }
      aria-modal={
        resolvedFullscreen && !useControlledFullscreen ? "true" : undefined
      }
      aria-label={
        resolvedFullscreen && !useControlledFullscreen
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
              onClick={() => setViewId("unified")}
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
              onClick={() => setViewId("split")}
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
              onClick={() => setViewId("source")}
            >
              <DiffIcon name="code" size={14} />
              {labels.sourceView}
            </button>
            {headerExtraViews?.map((extra) => (
              <button
                key={extra.id}
                type="button"
                className="kdoc-diff-btn"
                data-variant={activeViewId === extra.id ? "secondary" : "ghost"}
                data-size="xs"
                role="tab"
                aria-selected={activeViewId === extra.id}
                data-diff-view-tab={extra.id}
                onClick={() => setViewId(extra.id)}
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
            {!activeExtraView && hasCollapsibleContext && (
              <button
                type="button"
                className="kdoc-diff-btn"
                data-variant="outline"
                data-size="xs"
                data-diff-toggle-collapse=""
                aria-pressed={expandAllContext}
                onClick={toggleAllContext}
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
                  onClick={() => stepChange(-1)}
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
                  onClick={() => stepChange(1)}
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
                onClick={() => setOutlineOpen((v) => !v)}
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
              onClick={toggleFullscreen}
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
                  {resolvedEmptyCopy}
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
                            onClick={() => expandContextGroup(seg.id)}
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
                              onClick={() => expandContextGroup(seg.id)}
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

function UnifiedBlockSlot({
  block,
  isFocused,
  options,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
}) {
  const htmlObj = useMemo(
    () => ({ __html: renderBlockDiffHtml(block, "unified", options) }),
    [block, options],
  );
  return (
    <div
      data-diff-anchor={block.anchorId}
      className={
        isFocused ? "kdoc-diff-slot is-diff-focused" : "kdoc-diff-slot"
      }
      dangerouslySetInnerHTML={htmlObj}
    />
  );
}

function SplitBlockRow({
  block,
  isFocused,
  options,
  missingInSideLabel,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
  missingInSideLabel: string;
}) {
  const leftHtml = useMemo(() => {
    const html = renderSplitSideBlockHtml(block, "left", options);
    return html === null ? null : { __html: html };
  }, [block, options]);
  const rightHtml = useMemo(() => {
    const html = renderSplitSideBlockHtml(block, "right", options);
    return html === null ? null : { __html: html };
  }, [block, options]);

  return (
    <div
      data-diff-anchor={block.anchorId}
      className={
        isFocused
          ? "kdoc-diff-split-row is-diff-focused"
          : "kdoc-diff-split-row"
      }
    >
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

interface BlockExpansionIds {
  tableRows: string[];
  codeLines: string[];
}

function collectBlockExpansionIds(
  block: KdocBlockDiff,
  out: BlockExpansionIds = { tableRows: [], codeLines: [] },
): BlockExpansionIds {
  const detail = block.detail as unknown as {
    kind?: string;
    rowSegments?: { kind: string; id?: string }[];
    segments?: { kind: string; id?: string }[];
    children?: KdocBlockDiff[];
    items?: { blocks?: KdocBlockDiff[] }[];
    tabs?: { children?: KdocBlockDiff[] }[];
    columns?: { children?: KdocBlockDiff[] }[];
  };
  if (detail.kind === "table" && detail.rowSegments) {
    for (const seg of detail.rowSegments) {
      if (seg.kind === "collapsed_rows" && seg.id) out.tableRows.push(seg.id);
    }
  }
  if (
    (detail.kind === "codeBlock" || detail.kind === "mermaidBlock") &&
    detail.segments
  ) {
    for (const seg of detail.segments) {
      if (seg.kind === "collapsed_lines" && seg.id) out.codeLines.push(seg.id);
    }
  }
  const visit = (children: readonly KdocBlockDiff[] | undefined) => {
    for (const child of children ?? []) collectBlockExpansionIds(child, out);
  };
  visit(detail.children);
  for (const item of detail.items ?? []) visit(item.blocks);
  for (const tab of detail.tabs ?? []) visit(tab.children);
  for (const column of detail.columns ?? []) visit(column.children);
  return out;
}

function lookupSelectedTab(
  options: KdocDiffRenderOptions,
  anchorId: string,
): number | undefined {
  const selected = options.selectedTabs;
  if (!selected) return undefined;
  if (typeof (selected as ReadonlyMap<string, number>).get === "function") {
    return (selected as ReadonlyMap<string, number>).get(anchorId);
  }
  return Object.prototype.hasOwnProperty.call(selected, anchorId)
    ? (selected as Record<string, number>)[anchorId]
    : undefined;
}

function setHas(set: ReadonlySet<string> | undefined, id: string): boolean {
  return set?.has(id) ?? false;
}

/** True when a render-options change cannot affect this specific block. */
function blockOptionsEqual(
  a: KdocDiffRenderOptions,
  b: KdocDiffRenderOptions,
  block: KdocBlockDiff,
): boolean {
  if (a === b) return true;
  if (
    a.resourceAdapter !== b.resourceAdapter ||
    a.imageSourceMode !== b.imageSourceMode ||
    a.locale !== b.locale ||
    a.nested !== b.nested ||
    a.includeMetaBar !== b.includeMetaBar ||
    a.resolvedAssets !== b.resolvedAssets
  ) {
    return false;
  }
  const anchorId = block.anchorId;
  if (
    setHas(a.expandedAllTabs, anchorId) !==
      setHas(b.expandedAllTabs, anchorId) ||
    setHas(a.expandedSnippets, anchorId) !==
      setHas(b.expandedSnippets, anchorId) ||
    lookupSelectedTab(a, anchorId) !== lookupSelectedTab(b, anchorId)
  ) {
    return false;
  }
  const ids = collectBlockExpansionIds(block);
  for (const id of ids.tableRows) {
    if (
      setHas(a.expandedTableRowGroups, id) !==
      setHas(b.expandedTableRowGroups, id)
    ) {
      return false;
    }
  }
  for (const id of ids.codeLines) {
    if (
      setHas(a.expandedCodeLineGroups, id) !==
      setHas(b.expandedCodeLineGroups, id)
    ) {
      return false;
    }
  }
  return true;
}

const MemoUnifiedBlockSlot = memo(UnifiedBlockSlot, (prev, next) => {
  return (
    prev.block === next.block &&
    prev.isFocused === next.isFocused &&
    blockOptionsEqual(prev.options, next.options, next.block)
  );
});

const MemoSplitBlockRow = memo(SplitBlockRow, (prev, next) => {
  return (
    prev.block === next.block &&
    prev.isFocused === next.isFocused &&
    prev.missingInSideLabel === next.missingInSideLabel &&
    blockOptionsEqual(prev.options, next.options, next.block)
  );
});
