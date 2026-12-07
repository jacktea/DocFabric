// 框架无关命令式文档对比挂载入口（@docfabric/kdoc-diff/vanilla，零 React 运行时）。
import {
  attachKdocMermaid,
  escapeHtml,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  buildKdocDocumentDiff,
  type KdocDiffOutlineItem,
  type KdocDocumentDiffResult,
} from "../core/diff.ts";
import {
  renderBlockDiffHtml,
  renderSourceDiffHtml,
  renderSplitSideBlockHtml,
  type KdocDiffAssetRefs,
  type KdocDiffRenderOptions,
  type KdocDiffResolvedAssets,
} from "../core/diffRender.ts";
import { renderDiffIconHtml } from "../core/icons.ts";
import { normalizeDiffInput } from "../core/inputNormalize.ts";
import { buildKdocSourceDiff } from "../core/kdocToMarkdown.ts";
import { kdocDiffUiLabels, type KdocDiffUiLabels } from "../core/labels.ts";
import {
  resolveDiffAssets,
  unwrapPreviewHost,
  type DiffPreviewHostInput,
} from "../core/resourceResolve.ts";
import type {
  JSONContent,
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
  NormalizedDiffSide,
} from "../core/types.ts";

export interface KdocDiffVanillaExtraView {
  id: string;
  label: string;
  render: (container: HTMLElement) => void | string | (() => void);
}

export interface MountKdocDiffOptions {
  left: KdocDiffSideInput;
  right: KdocDiffSideInput;
  emptyCopy?: string;
  defaultViewMode?: KdocDiffViewMode;
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  enableSimilarityMatch?: boolean;
  collapseUnchanged?: boolean;
  headerExtraViews?: readonly KdocDiffVanillaExtraView[];
  fullscreenMode?: "internal" | "controlled";
  isFullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  resourceAdapter?: KdocResourceAdapter | null;
  imageSourceMode?: KdocImageSourceMode;
  previewHost?: DiffPreviewHostInput;
  resolveAssets?: (refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>;
  highlightedBlockId?: string | null;
  locale?: string;
  theme?: KdocDiffTheme;
  onImportWarnings?: (
    side: "left" | "right",
    warnings: readonly KdocHtmlImportWarning[],
  ) => void;
  className?: string;
}

export interface KdocDiffHandle {
  update(nextOptions: Partial<MountKdocDiffOptions>): void;
  setViewMode(mode: string): void;
  setFullscreen(open: boolean): void;
  getStats(): KdocDocumentDiffResult["stats"];
  destroy(): void;
}

const NARROW_SPLIT_BREAKPOINT = 768;
const COMPACT_SPLIT_HINT_BREAKPOINT = 1040;

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") {
    return false;
  }
  const el = target as HTMLElement;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) return true;
  return Boolean(el.closest?.("[contenteditable='true']"));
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

export function mountKdocDiff(
  target: HTMLElement,
  initialOptions: MountKdocDiffOptions,
): KdocDiffHandle {
  if (!target) {
    throw new Error("mountKdocDiff requires a target HTMLElement");
  }
  const doc = target.ownerDocument;
  const win =
    doc.defaultView ?? (typeof window !== "undefined" ? window : null);

  let opts: MountKdocDiffOptions = { ...initialOptions };
  let destroyed = false;

  let internalViewMode: string = opts.defaultViewMode ?? "unified";
  let internalFullscreen = false;
  let expandAllContext = !(opts.collapseUnchanged ?? true);
  let outlineOpen = false;
  let activeChangeIndex = -1;
  let focusedAnchorId: string | null = null;
  let containerWidth = win ? win.innerWidth : 1280;

  let expandedContextGroups = new Set<string>();
  let expandedTableRowGroups = new Set<string>();
  let expandedCodeLineGroups = new Set<string>();
  let expandedSourceHunks = new Set<string>();
  let selectedTabs = new Map<string, number>();
  let expandedAllTabs = new Set<string>();
  let expandedSnippets = new Set<string>();

  let resolvedAssets: KdocDiffResolvedAssets = {};
  let assetsAbortController: AbortController | null = null;
  let releaseAssets = () => {};
  let detachMermaid = () => {};
  let cleanupExtraView: (() => void) | null = null;

  let prevLeftInput: KdocDiffSideInput | null = null;
  let prevRightInput: KdocDiffSideInput | null = null;
  let prevResourceKey: unknown = undefined;
  let prevImageMode: KdocImageSourceMode | undefined = undefined;
  let prevLeftBlocksRef: JSONContent[] | null = null;
  let prevRightBlocksRef: JSONContent[] | null = null;
  let prevHighlightedId: string | null | undefined = undefined;

  let normalizedLeft: NormalizedDiffSide = {
    label: "",
    blocks: [],
    warnings: [],
    format: "blocks",
  };
  let normalizedRight: NormalizedDiffSide = {
    label: "",
    blocks: [],
    warnings: [],
    format: "blocks",
  };
  let diffResult: KdocDocumentDiffResult = buildKdocDocumentDiff([], [], {
    collapseUnchanged: true,
  });

  // 稳定 DOM 骨架
  const rootEl = doc.createElement("div");
  rootEl.setAttribute("data-kdoc-diff", "");

  const toolbarEl = doc.createElement("div");
  toolbarEl.className = "kdoc-diff-toolbar";
  toolbarEl.setAttribute("role", "toolbar");

  const noticesEl = doc.createElement("div");
  noticesEl.className = "kdoc-diff-notices";
  noticesEl.style.display = "contents";

  const workspaceEl = doc.createElement("div");
  workspaceEl.className = "kdoc-diff-workspace";

  const tocSidebarEl = doc.createElement("aside");
  tocSidebarEl.className = "kdoc-diff-toc-sidebar";
  tocSidebarEl.hidden = true;

  const bodyEl = doc.createElement("div");
  bodyEl.className = "kdoc-diff-body kdoc-body";
  bodyEl.setAttribute("role", "region");
  bodyEl.tabIndex = 0;

  workspaceEl.append(tocSidebarEl, bodyEl);
  rootEl.append(toolbarEl, noticesEl, workspaceEl);
  target.innerHTML = "";
  target.append(rootEl);

  const getActiveViewId = () => opts.viewMode ?? internalViewMode;
  const isControlledFullscreen = () =>
    opts.fullscreenMode === "controlled" || opts.isFullscreen !== undefined;
  const getResolvedFullscreen = () =>
    isControlledFullscreen() ? Boolean(opts.isFullscreen) : internalFullscreen;

  const getEffectiveLocale = () => {
    const hostInstance = unwrapPreviewHost(opts.previewHost);
    return opts.locale ?? hostInstance?.locale;
  };

  const getEffectiveImageSourceMode = (): KdocImageSourceMode => {
    const hostInstance = unwrapPreviewHost(opts.previewHost);
    return (
      opts.imageSourceMode ??
      opts.resourceAdapter?.imageSourceMode ??
      (hostInstance ? "asset-only" : "external-allowed")
    );
  };

  const getLabels = (): KdocDiffUiLabels =>
    kdocDiffUiLabels(getEffectiveLocale());

  const scheduleRaf = (fn: () => void) => {
    if (win && typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(fn);
    } else if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(fn);
    } else {
      setTimeout(fn, 0);
    }
  };

  const scrollToAnchor = (anchorId: string) => {
    const el = rootEl.querySelector<HTMLElement>(
      `[data-diff-anchor="${anchorId}"]`,
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const focusAnchor = (anchorId: string, collapseGroupId?: string) => {
    let changed = false;
    if (collapseGroupId && !expandedContextGroups.has(collapseGroupId)) {
      expandedContextGroups.add(collapseGroupId);
      changed = true;
    }
    if (focusedAnchorId !== anchorId) {
      focusedAnchorId = anchorId;
      changed = true;
    }
    const idx = diffResult.changedBlockIds.indexOf(anchorId);
    if (idx !== -1 && activeChangeIndex !== idx) {
      activeChangeIndex = idx;
      changed = true;
    }
    if (changed) {
      render();
    }
    scheduleRaf(() => scrollToAnchor(anchorId));
  };

  const stepChange = (delta: 1 | -1) => {
    const changedIds = diffResult.changedBlockIds;
    if (changedIds.length === 0) return;
    const nextIdx =
      activeChangeIndex === -1
        ? delta === 1
          ? 0
          : changedIds.length - 1
        : (activeChangeIndex + delta + changedIds.length) % changedIds.length;
    const targetAnchorId = changedIds[nextIdx];
    const block = diffResult.blocks.find((b) => b.anchorId === targetAnchorId);
    activeChangeIndex = nextIdx;
    focusAnchor(targetAnchorId, block?.collapseGroupId);
  };

  const setViewModeInternal = (mode: string) => {
    if (opts.viewMode === undefined) {
      internalViewMode = mode;
    }
    opts.onViewModeChange?.(mode);
    render();
  };

  const setFullscreenInternal = (open: boolean, restoreFocus = false) => {
    if (!isControlledFullscreen()) {
      internalFullscreen = open;
    }
    opts.onFullscreenChange?.(open);
    render();
    if (restoreFocus) {
      scheduleRaf(() => {
        const fsBtn = toolbarEl.querySelector<HTMLButtonElement>(
          "[data-diff-fullscreen-toggle]",
        );
        fsBtn?.focus();
      });
    }
  };

  const buildOutlineHtml = (labels: KdocDiffUiLabels): string => {
    const itemsHtml =
      diffResult.outline.length === 0
        ? `<p class="kdoc-diff-toc-empty">${escapeHtml(labels.outlineEmpty)}</p>`
        : `<ul class="kdoc-diff-toc-list">${diffResult.outline
            .map((item) => {
              const indicator = outlineToneIndicator(item);
              const isActive = focusedAnchorId === item.blockAnchorId;
              const badgeVariant =
                item.dominantChange === "removed"
                  ? "destructive"
                  : item.dominantChange === "added"
                    ? "success"
                    : "warning";
              return `<li class="kdoc-diff-toc-li kdoc-diff-toc-level-${item.level}"><button type="button" data-variant="ghost" data-size="xs" data-diff-toc-anchor="${escapeHtml(item.blockAnchorId)}"${
                item.collapseGroupId
                  ? ` data-diff-toc-collapse="${escapeHtml(item.collapseGroupId)}"`
                  : ""
              }${isActive ? ' aria-current="location"' : ""} class="kdoc-diff-btn kdoc-diff-toc-item${
                isActive ? " is-active" : ""
              }"><span class="kdoc-diff-toc-text">${escapeHtml(item.text)}</span>${
                item.hasChanges
                  ? `<span class="kdoc-diff-stat-badge kdoc-diff-toc-badge" data-variant="${badgeVariant}">${escapeHtml(indicator)}${item.changeCount}</span>`
                  : ""
              }</button></li>`;
            })
            .join("")}</ul>`;

    return `<nav class="kdoc-diff-toc-nav" aria-label="${escapeHtml(labels.outlineNavLabel)}" data-diff-outline-panel=""><div class="kdoc-diff-toc-head"><span class="kdoc-diff-toc-title">${escapeHtml(labels.outlineTitle)}</span><button type="button" class="kdoc-diff-btn" data-variant="ghost" data-size="icon-xs" aria-label="${escapeHtml(labels.outlineCloseAria)}" data-diff-outline-close="">${renderDiffIconHtml("close", 14)}</button></div>${itemsHtml}</nav>`;
  };

  const syncInputsAndAssets = () => {
    const imageSourceMode = getEffectiveImageSourceMode();
    const inputsChanged =
      prevLeftInput !== opts.left ||
      prevRightInput !== opts.right ||
      prevResourceKey !== opts.resourceAdapter ||
      prevImageMode !== imageSourceMode;

    if (inputsChanged) {
      prevLeftInput = opts.left;
      prevRightInput = opts.right;
      prevResourceKey = opts.resourceAdapter;
      prevImageMode = imageSourceMode;

      normalizedLeft = normalizeDiffInput(opts.left, {
        side: "left",
        resourceAdapter: opts.resourceAdapter,
        imageSourceMode,
        onImportWarnings: opts.onImportWarnings,
      });
      normalizedRight = normalizeDiffInput(opts.right, {
        side: "right",
        resourceAdapter: opts.resourceAdapter,
        imageSourceMode,
        onImportWarnings: opts.onImportWarnings,
      });
    }

    const blocksChanged =
      prevLeftBlocksRef !== normalizedLeft.blocks ||
      prevRightBlocksRef !== normalizedRight.blocks;

    if (blocksChanged) {
      prevLeftBlocksRef = normalizedLeft.blocks;
      prevRightBlocksRef = normalizedRight.blocks;

      expandedContextGroups = new Set();
      expandedTableRowGroups = new Set();
      expandedCodeLineGroups = new Set();
      expandedSourceHunks = new Set();
      selectedTabs = new Map();
      expandedAllTabs = new Set();
      expandedSnippets = new Set();

      assetsAbortController?.abort();
      releaseAssets();
      releaseAssets = () => {};
      resolvedAssets = {};

      const controller = new AbortController();
      assetsAbortController = controller;
      void resolveDiffAssets(normalizedLeft.blocks, normalizedRight.blocks, {
        resourceAdapter: opts.resourceAdapter,
        previewHost: opts.previewHost,
        resolveAssets: opts.resolveAssets,
        locale: getEffectiveLocale(),
        signal: controller.signal,
      }).then((handle) => {
        if (destroyed || controller.signal.aborted) {
          handle.release();
          return;
        }
        releaseAssets = handle.release;
        resolvedAssets = handle.assets;
        renderBodyOnly();
      });
    }

    diffResult = buildKdocDocumentDiff(
      normalizedLeft.blocks,
      normalizedRight.blocks,
      {
        enableSimilarityMatch: opts.enableSimilarityMatch ?? true,
        collapseUnchanged: !expandAllContext,
      },
    );

    if (
      opts.highlightedBlockId &&
      opts.highlightedBlockId !== prevHighlightedId
    ) {
      prevHighlightedId = opts.highlightedBlockId;
      const match = diffResult.blocks.find(
        (b) =>
          b.blockId === opts.highlightedBlockId ||
          b.anchorId === opts.highlightedBlockId,
      );
      if (match) {
        if (match.collapseGroupId) {
          expandedContextGroups.add(match.collapseGroupId);
        }
        focusedAnchorId = match.anchorId;
        const idx = diffResult.changedBlockIds.indexOf(match.anchorId);
        if (idx !== -1) activeChangeIndex = idx;
      }
    } else if (!opts.highlightedBlockId) {
      prevHighlightedId = opts.highlightedBlockId;
    }

    const changedIds = diffResult.changedBlockIds;
    if (changedIds.length === 0) {
      activeChangeIndex = -1;
    } else if (activeChangeIndex >= changedIds.length) {
      activeChangeIndex = changedIds.length - 1;
    }
  };

  const renderBodyOnly = () => {
    if (destroyed) return;
    detachMermaid();
    detachMermaid = () => {};
    if (cleanupExtraView) {
      cleanupExtraView();
      cleanupExtraView = null;
    }

    const labels = getLabels();
    const activeViewId = getActiveViewId();
    const resolvedFullscreen = getResolvedFullscreen();
    const activeExtraView =
      opts.headerExtraViews?.find((v) => v.id === activeViewId) ?? null;
    const isNarrowViewport =
      !resolvedFullscreen && containerWidth < NARROW_SPLIT_BREAKPOINT;
    const effectiveViewMode = activeExtraView
      ? activeExtraView.id
      : activeViewId === "split" && isNarrowViewport
        ? "unified"
        : activeViewId;

    const renderOptions: KdocDiffRenderOptions = {
      expandedTableRowGroups,
      expandedCodeLineGroups,
      selectedTabs,
      expandedAllTabs,
      expandedSnippets,
      resolvedAssets,
      resourceAdapter: opts.resourceAdapter,
      imageSourceMode: getEffectiveImageSourceMode(),
      locale: getEffectiveLocale(),
    };

    if (activeExtraView) {
      bodyEl.innerHTML = `<div class="kdoc-diff-extra-view" data-diff-extra-view="${escapeHtml(activeExtraView.id)}"></div>`;
      const extraHost = bodyEl.firstElementChild as HTMLElement;
      const res = activeExtraView.render(extraHost);
      if (typeof res === "string") {
        extraHost.innerHTML = res;
      } else if (typeof res === "function") {
        cleanupExtraView = res;
      }
      return;
    }

    const parts: string[] = [];
    if (diffResult.changedBlockIds.length === 0) {
      parts.push(
        `<div class="kdoc-diff-empty-banner" role="status">${escapeHtml(opts.emptyCopy ?? labels.emptyCopy)}</div>`,
      );
    }

    if (effectiveViewMode === "source") {
      const sourceDiff = buildKdocSourceDiff(
        normalizedLeft.blocks,
        normalizedRight.blocks,
        {
          collapseUnchanged: !expandAllContext,
          locale: getEffectiveLocale(),
        },
      );
      const notice = sourceDiff.truncated
        ? `<div class="kdoc-diff-notice" role="status">${renderDiffIconHtml("info", 15)}<span>${escapeHtml(labels.sourceTruncatedNotice)}</span></div>`
        : "";
      parts.push(
        `<div class="kdoc-diff-source-view" data-diff-source-view="">${notice}<div>${renderSourceDiffHtml(sourceDiff, expandedSourceHunks)}</div></div>`,
      );
    } else if (effectiveViewMode === "unified") {
      const slotsHtml = diffResult.segments
        .map((seg) => {
          if (seg.kind === "collapsed" && !expandedContextGroups.has(seg.id)) {
            return `<div class="kdoc-diff-context-fold" data-diff-collapse-group="${escapeHtml(seg.id)}"><button type="button" data-variant="ghost" data-size="xs" class="kdoc-diff-btn kdoc-diff-context-fold-btn" data-diff-expand-context="${escapeHtml(seg.id)}">${escapeHtml(labels.expandContextBlocks(seg.count))}</button></div>`;
          }
          const blocksToRender =
            seg.kind === "collapsed" ? seg.blocks : [seg.block];
          return blocksToRender
            .map((block) => {
              const focusedCls =
                focusedAnchorId === block.anchorId ? " is-diff-focused" : "";
              return `<div data-diff-anchor="${escapeHtml(block.anchorId)}" class="kdoc-diff-slot${focusedCls}">${renderBlockDiffHtml(block, "unified", renderOptions)}</div>`;
            })
            .join("");
        })
        .join("");
      parts.push(
        `<div class="kdoc-diff-unified-view" data-diff-unified-view="">${slotsHtml}</div>`,
      );
    } else if (effectiveViewMode === "split") {
      const rowsHtml = diffResult.segments
        .map((seg) => {
          if (seg.kind === "collapsed" && !expandedContextGroups.has(seg.id)) {
            return `<div class="kdoc-diff-context-fold kdoc-diff-split-fold-span" data-diff-collapse-group="${escapeHtml(seg.id)}"><button type="button" data-variant="ghost" data-size="xs" class="kdoc-diff-btn kdoc-diff-context-fold-btn" data-diff-expand-context="${escapeHtml(seg.id)}">${escapeHtml(labels.expandContextBlocks(seg.count))}</button></div>`;
          }
          const blocksToRender =
            seg.kind === "collapsed" ? seg.blocks : [seg.block];
          return blocksToRender
            .map((block) => {
              const leftHtml = renderSplitSideBlockHtml(
                block,
                "left",
                renderOptions,
              );
              const rightHtml = renderSplitSideBlockHtml(
                block,
                "right",
                renderOptions,
              );
              const focusedCls =
                focusedAnchorId === block.anchorId ? " is-diff-focused" : "";
              const leftCell =
                leftHtml !== null
                  ? `<div class="kdoc-diff-split-cell kdoc-diff-split-left">${leftHtml}</div>`
                  : `<div class="kdoc-diff-split-cell kdoc-diff-split-empty" aria-label="${escapeHtml(labels.missingInSide)}"><span>${escapeHtml(labels.missingInSide)}</span></div>`;
              const rightCell =
                rightHtml !== null
                  ? `<div class="kdoc-diff-split-cell kdoc-diff-split-right">${rightHtml}</div>`
                  : `<div class="kdoc-diff-split-cell kdoc-diff-split-empty" aria-label="${escapeHtml(labels.missingInSide)}"><span>${escapeHtml(labels.missingInSide)}</span></div>`;
              return `<div data-diff-anchor="${escapeHtml(block.anchorId)}" class="kdoc-diff-split-row${focusedCls}">${leftCell}${rightCell}</div>`;
            })
            .join("");
        })
        .join("");

      parts.push(
        `<div class="kdoc-diff-split-view" data-diff-split-view=""><div class="kdoc-diff-split-header"><div class="kdoc-diff-split-col-title">${escapeHtml(normalizedLeft.label)}</div><div class="kdoc-diff-split-col-title">${escapeHtml(normalizedRight.label)}</div></div><div class="kdoc-diff-split-grid">${rowsHtml}</div></div>`,
      );
    }

    bodyEl.innerHTML = parts.join("");
    detachMermaid = attachKdocMermaid(rootEl);
  };

  const render = () => {
    if (destroyed) return;
    syncInputsAndAssets();

    const labels = getLabels();
    const activeViewId = getActiveViewId();
    const controlledFs = isControlledFullscreen();
    const resolvedFullscreen = getResolvedFullscreen();
    const activeExtraView =
      opts.headerExtraViews?.find((v) => v.id === activeViewId) ?? null;

    const isNarrowViewport =
      !resolvedFullscreen && containerWidth < NARROW_SPLIT_BREAKPOINT;
    const effectiveViewMode = activeExtraView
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

    const rootClasses = [
      "kdoc-diff",
      resolvedFullscreen && !controlledFs ? "kdoc-diff-fullscreen" : "",
      resolvedFullscreen && controlledFs ? "kdoc-diff-host-fullscreen" : "",
      opts.className ?? "",
    ]
      .filter(Boolean)
      .join(" ");
    rootEl.className = rootClasses;
    rootEl.setAttribute("data-view-mode", effectiveViewMode);
    rootEl.setAttribute(
      "data-fullscreen",
      resolvedFullscreen ? "true" : "false",
    );
    if (opts.theme) {
      rootEl.setAttribute("data-kdoc-diff-theme", opts.theme);
    } else {
      rootEl.removeAttribute("data-kdoc-diff-theme");
    }

    if (resolvedFullscreen && !controlledFs) {
      rootEl.setAttribute("role", "dialog");
      rootEl.setAttribute("aria-modal", "true");
      rootEl.setAttribute("aria-label", labels.fullscreenDialogAria);
    } else {
      rootEl.removeAttribute("role");
      rootEl.removeAttribute("aria-modal");
      rootEl.removeAttribute("aria-label");
    }

    toolbarEl.setAttribute("aria-label", labels.toolbarLabel);
    tocSidebarEl.setAttribute("aria-label", labels.tocSidebarAria);
    bodyEl.setAttribute("aria-label", labels.diffBodyRegionAria);

    const changedIds = diffResult.changedBlockIds;
    const hasCollapsibleContext =
      diffResult.stats.collapsedBlocks > 0 || expandAllContext;
    const isWideTocDock =
      resolvedFullscreen || containerWidth >= COMPACT_SPLIT_HINT_BREAKPOINT;
    const stepperDisplayIndex =
      changedIds.length === 0 ? 0 : Math.max(0, activeChangeIndex + 1);

    const extraTabsHtml = (opts.headerExtraViews ?? [])
      .map(
        (extra) =>
          `<button type="button" class="kdoc-diff-btn" data-variant="${
            activeViewId === extra.id ? "secondary" : "ghost"
          }" data-size="xs" role="tab" aria-selected="${
            activeViewId === extra.id ? "true" : "false"
          }" data-diff-view-tab="${escapeHtml(extra.id)}">${renderDiffIconHtml(
            "article",
            14,
          )}${escapeHtml(extra.label)}</button>`,
      )
      .join("");

    const statsHtml =
      changedIds.length === 0
        ? `<span class="kdoc-diff-stat-badge" data-variant="outline" data-diff-stat="empty">${escapeHtml(labels.zeroChanges)}</span>`
        : [
            diffResult.stats.added > 0
              ? `<span class="kdoc-diff-stat-badge" data-variant="success" data-diff-stat="added">${escapeHtml(labels.addedCount(diffResult.stats.added))}</span>`
              : "",
            diffResult.stats.modified > 0
              ? `<span class="kdoc-diff-stat-badge" data-variant="warning" data-diff-stat="modified">${escapeHtml(labels.modifiedCount(diffResult.stats.modified))}</span>`
              : "",
            diffResult.stats.moved > 0
              ? `<span class="kdoc-diff-stat-badge" data-variant="info" data-diff-stat="moved">${escapeHtml(labels.movedCount(diffResult.stats.moved))}</span>`
              : "",
            diffResult.stats.removed > 0
              ? `<span class="kdoc-diff-stat-badge" data-variant="destructive" data-diff-stat="removed">${escapeHtml(labels.removedCount(diffResult.stats.removed))}</span>`
              : "",
          ]
            .filter(Boolean)
            .join("");

    const collapseBtnHtml =
      !activeExtraView && hasCollapsibleContext
        ? `<button type="button" class="kdoc-diff-btn" data-variant="outline" data-size="xs" data-diff-toggle-collapse="" aria-pressed="${
            expandAllContext ? "true" : "false"
          }">${renderDiffIconHtml("unfold_more", 14)}${escapeHtml(
            expandAllContext ? labels.collapseUnchanged : labels.expandAll,
          )}</button>`
        : "";

    const stepperHtml =
      !activeExtraView && activeViewId !== "source"
        ? `<div class="kdoc-diff-stepper" role="group" aria-label="${escapeHtml(labels.stepperLabel)}"><button type="button" class="kdoc-diff-btn" data-variant="outline" data-size="xs" data-diff-step="prev" aria-label="${escapeHtml(labels.prevChangeAria)}"${
            changedIds.length === 0 ? " disabled" : ""
          }>${renderDiffIconHtml("arrow_upward", 13)}${escapeHtml(
            labels.prevChange,
          )}</button><span class="kdoc-diff-stepper-count" aria-live="polite" data-diff-step-counter="">${stepperDisplayIndex} / ${changedIds.length}</span><button type="button" class="kdoc-diff-btn" data-variant="outline" data-size="xs" data-diff-step="next" aria-label="${escapeHtml(labels.nextChangeAria)}"${
            changedIds.length === 0 ? " disabled" : ""
          }>${escapeHtml(labels.nextChange)}${renderDiffIconHtml("arrow_downward", 13)}</button></div>`
        : "";

    const outlineToggleHtml =
      !activeExtraView && activeViewId !== "source"
        ? `<button type="button" class="kdoc-diff-btn" data-variant="${
            outlineOpen ? "secondary" : "outline"
          }" data-size="xs" data-diff-outline-toggle="" aria-expanded="${
            outlineOpen ? "true" : "false"
          }">${renderDiffIconHtml("panel_left", 14)}${escapeHtml(labels.outlineToggle)}${
            diffResult.outline.length > 0
              ? `<span class="kdoc-diff-outline-count">(${diffResult.outline.length})</span>`
              : ""
          }</button>`
        : "";

    const fullscreenVariant = resolvedFullscreen
      ? "secondary"
      : showCompactSplitHint
        ? "default"
        : "outline";

    const outlinePopoverHtml =
      outlineOpen && !isWideTocDock && !activeExtraView
        ? `<div class="kdoc-diff-toc-popover">${buildOutlineHtml(labels)}</div>`
        : "";

    toolbarEl.innerHTML = `<div class="kdoc-diff-toolbar-row"><div class="kdoc-diff-versions"><span class="kdoc-diff-version-label">${escapeHtml(
      normalizedLeft.label,
    )}</span><span class="kdoc-diff-version-arrow" aria-hidden="true">→</span><span class="kdoc-diff-version-label">${escapeHtml(
      normalizedRight.label,
    )}</span></div><div class="kdoc-diff-view-tabs" role="tablist" aria-label="${escapeHtml(
      labels.viewTabsLabel,
    )}"><button type="button" class="kdoc-diff-btn" data-variant="${
      activeViewId === "unified" ? "secondary" : "ghost"
    }" data-size="xs" role="tab" aria-selected="${
      activeViewId === "unified" ? "true" : "false"
    }" data-diff-view-tab="unified">${renderDiffIconHtml("view_list", 14)}${escapeHtml(
      labels.unifiedView,
    )}</button><button type="button" class="kdoc-diff-btn" data-variant="${
      activeViewId === "split" ? "secondary" : "ghost"
    }" data-size="xs" role="tab" aria-selected="${
      activeViewId === "split" ? "true" : "false"
    }" data-diff-view-tab="split">${renderDiffIconHtml("compare_arrows", 14)}${escapeHtml(
      labels.splitView,
    )}</button><button type="button" class="kdoc-diff-btn" data-variant="${
      activeViewId === "source" ? "secondary" : "ghost"
    }" data-size="xs" role="tab" aria-selected="${
      activeViewId === "source" ? "true" : "false"
    }" data-diff-view-tab="source">${renderDiffIconHtml("code", 14)}${escapeHtml(
      labels.sourceView,
    )}</button>${extraTabsHtml}</div></div><div class="kdoc-diff-toolbar-row"><div class="kdoc-diff-stats" aria-label="${escapeHtml(
      labels.statsLabel,
    )}">${statsHtml}</div><div class="kdoc-diff-actions">${collapseBtnHtml}${stepperHtml}${outlineToggleHtml}<button type="button" class="kdoc-diff-btn" data-variant="${fullscreenVariant}" data-size="xs" data-diff-fullscreen-toggle="" aria-pressed="${
      resolvedFullscreen ? "true" : "false"
    }">${renderDiffIconHtml(
      resolvedFullscreen ? "close" : "open_in_full",
      14,
    )}${escapeHtml(
      resolvedFullscreen ? labels.fullscreenExit : labels.fullscreenEnter,
    )}</button></div></div>${outlinePopoverHtml}`;

    const noticeHtmlParts: string[] = [];
    if (showNarrowSplitFallback) {
      noticeHtmlParts.push(
        `<div class="kdoc-diff-notice" role="status" data-diff-narrow-fallback="">${renderDiffIconHtml("info", 15)}<span>${escapeHtml(labels.narrowSplitFallback)}</span></div>`,
      );
    }
    if (showCompactSplitHint) {
      noticeHtmlParts.push(
        `<div class="kdoc-diff-notice" role="status" data-diff-compact-hint="">${renderDiffIconHtml("info", 15)}<span>${escapeHtml(labels.compactSplitHint)}</span></div>`,
      );
    }
    noticesEl.innerHTML = noticeHtmlParts.join("");

    if (outlineOpen && isWideTocDock && !activeExtraView) {
      tocSidebarEl.hidden = false;
      tocSidebarEl.innerHTML = buildOutlineHtml(labels);
    } else {
      tocSidebarEl.hidden = true;
      tocSidebarEl.innerHTML = "";
    }

    renderBodyOnly();
  };

  // 事件委托：工具栏、大纲、折叠、Tabs、片段正文
  const onRootClick = (event: MouseEvent) => {
    const rawTarget = event.target;
    if (
      !rawTarget ||
      typeof (rawTarget as HTMLElement).closest !== "function"
    ) {
      return;
    }
    const el = rawTarget as HTMLElement;

    const viewTabBtn = el.closest<HTMLElement>("[data-diff-view-tab]");
    if (viewTabBtn) {
      const mode = viewTabBtn.getAttribute("data-diff-view-tab");
      if (mode) setViewModeInternal(mode);
      return;
    }

    if (el.closest("[data-diff-toggle-collapse]")) {
      expandAllContext = !expandAllContext;
      if (!expandAllContext) {
        expandedContextGroups = new Set();
      }
      render();
      return;
    }

    const stepBtn = el.closest<HTMLElement>("[data-diff-step]");
    if (stepBtn) {
      const dir = stepBtn.getAttribute("data-diff-step");
      stepChange(dir === "prev" ? -1 : 1);
      return;
    }

    if (el.closest("[data-diff-outline-toggle]")) {
      outlineOpen = !outlineOpen;
      render();
      return;
    }

    if (el.closest("[data-diff-outline-close]")) {
      outlineOpen = false;
      render();
      return;
    }

    if (el.closest("[data-diff-fullscreen-toggle]")) {
      setFullscreenInternal(!getResolvedFullscreen(), false);
      return;
    }

    const tocAnchorBtn = el.closest<HTMLElement>("[data-diff-toc-anchor]");
    if (tocAnchorBtn) {
      const anchorId = tocAnchorBtn.getAttribute("data-diff-toc-anchor");
      const collapseGroupId =
        tocAnchorBtn.getAttribute("data-diff-toc-collapse") ?? undefined;
      const isWideTocDock =
        getResolvedFullscreen() ||
        containerWidth >= COMPACT_SPLIT_HINT_BREAKPOINT;
      if (!isWideTocDock) {
        outlineOpen = false;
      }
      if (anchorId) {
        focusAnchor(anchorId, collapseGroupId);
      }
      return;
    }

    const expandCtxBtn = el.closest<HTMLElement>("[data-diff-expand-context]");
    if (expandCtxBtn) {
      const id = expandCtxBtn.getAttribute("data-diff-expand-context");
      if (id) {
        expandedContextGroups.add(id);
        renderBodyOnly();
      }
      return;
    }

    const tableFoldBtn = el.closest<HTMLElement>(
      "[data-diff-expand-table-rows]",
    );
    if (tableFoldBtn) {
      const id = tableFoldBtn.getAttribute("data-diff-expand-table-rows");
      if (id) {
        expandedTableRowGroups.add(id);
        renderBodyOnly();
      }
      return;
    }

    const codeFoldBtn = el.closest<HTMLElement>(
      "[data-diff-expand-code-lines]",
    );
    if (codeFoldBtn) {
      const id = codeFoldBtn.getAttribute("data-diff-expand-code-lines");
      if (id) {
        expandedCodeLineGroups.add(id);
        renderBodyOnly();
      }
      return;
    }

    const sourceHunkBtn = el.closest<HTMLElement>(
      "[data-diff-expand-source-hunk]",
    );
    if (sourceHunkBtn) {
      const id = sourceHunkBtn.getAttribute("data-diff-expand-source-hunk");
      if (id) {
        expandedSourceHunks.add(id);
        renderBodyOnly();
      }
      return;
    }

    const tabBtn = el.closest<HTMLElement>("[data-diff-tab-index]");
    if (tabBtn) {
      const blockAnchor = tabBtn.getAttribute("data-diff-tabs-block");
      const tabIdx = Number(tabBtn.getAttribute("data-diff-tab-index"));
      if (blockAnchor && Number.isInteger(tabIdx)) {
        selectedTabs.set(blockAnchor, tabIdx);
        renderBodyOnly();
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
      if (blockAnchor) {
        if (expandedAllTabs.has(blockAnchor))
          expandedAllTabs.delete(blockAnchor);
        else expandedAllTabs.add(blockAnchor);
        renderBodyOnly();
      }
      return;
    }

    const snippetToggleBtn = el.closest<HTMLElement>(
      "[data-diff-toggle-snippet]",
    );
    if (snippetToggleBtn) {
      const blockAnchor = snippetToggleBtn.getAttribute(
        "data-diff-toggle-snippet",
      );
      if (blockAnchor) {
        if (expandedSnippets.has(blockAnchor))
          expandedSnippets.delete(blockAnchor);
        else expandedSnippets.add(blockAnchor);
        renderBodyOnly();
      }
    }
  };

  rootEl.addEventListener("click", onRootClick);

  const measureWidth = () => {
    const rectWidth = rootEl.getBoundingClientRect?.().width ?? 0;
    const winWidth = win ? win.innerWidth : 1280;
    const next = rectWidth > 0 ? rectWidth : winWidth;
    if (next !== containerWidth) {
      containerWidth = next;
      render();
    }
  };

  let resizeObserver: ResizeObserver | null = null;
  const ResizeObserverCtor =
    (win as unknown as { ResizeObserver?: typeof ResizeObserver } | null)
      ?.ResizeObserver ??
    (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
  if (ResizeObserverCtor) {
    resizeObserver = new ResizeObserverCtor((entries) => {
      const entryWidth = entries[0]?.contentRect?.width ?? 0;
      if (entryWidth > 0) {
        if (entryWidth !== containerWidth) {
          containerWidth = entryWidth;
          render();
        }
      } else {
        measureWidth();
      }
    });
    resizeObserver.observe(rootEl);
  }
  win?.addEventListener("resize", measureWidth);

  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (destroyed || !getResolvedFullscreen()) return;
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const openOverlays = Array.from(
      doc.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], [data-state="open"][data-slot="sheet-content"], [data-state="open"][data-slot="select-content"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"]',
      ),
    );
    if (
      openOverlays.some(
        (el) => el !== rootEl && !el.contains(rootEl) && !rootEl.contains(el),
      )
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setFullscreenInternal(false, true);
  };

  const onKeyDownBubble = (event: KeyboardEvent) => {
    if (destroyed || event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key !== "j" && event.key !== "k") return;
    const composedTarget =
      typeof event.composedPath === "function"
        ? event.composedPath()[0]
        : event.target;
    const rootNode = rootEl.getRootNode?.();
    const shadowActive =
      rootNode && "activeElement" in rootNode
        ? (rootNode as ShadowRoot).activeElement
        : null;
    if (
      isEditableElement(composedTarget) ||
      isEditableElement(event.target) ||
      isEditableElement(doc.activeElement) ||
      isEditableElement(shadowActive)
    ) {
      return;
    }
    const openDialogs = Array.from(
      doc.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
    );
    if (openDialogs.some((dlg) => dlg !== rootEl && !dlg.contains(rootEl))) {
      return;
    }
    if (diffResult.changedBlockIds.length === 0) return;
    event.preventDefault();
    stepChange(event.key === "j" ? 1 : -1);
  };

  win?.addEventListener("keydown", onKeyDownCapture, true);
  win?.addEventListener("keydown", onKeyDownBubble);

  // 初始测量并渲染
  const initialRectWidth = rootEl.getBoundingClientRect?.().width ?? 0;
  if (initialRectWidth > 0) containerWidth = initialRectWidth;
  render();

  return {
    update(nextOptions) {
      if (destroyed) return;
      const prevCollapse = opts.collapseUnchanged;
      opts = { ...opts, ...nextOptions };
      if (
        nextOptions.collapseUnchanged !== undefined &&
        nextOptions.collapseUnchanged !== prevCollapse
      ) {
        expandAllContext = !nextOptions.collapseUnchanged;
      }
      render();
    },
    setViewMode(mode) {
      if (destroyed) return;
      setViewModeInternal(mode);
    },
    setFullscreen(open) {
      if (destroyed) return;
      setFullscreenInternal(open, false);
    },
    getStats() {
      return { ...diffResult.stats };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      assetsAbortController?.abort();
      releaseAssets();
      detachMermaid();
      if (cleanupExtraView) {
        cleanupExtraView();
        cleanupExtraView = null;
      }
      resizeObserver?.disconnect();
      win?.removeEventListener("resize", measureWidth);
      win?.removeEventListener("keydown", onKeyDownCapture, true);
      win?.removeEventListener("keydown", onKeyDownBubble);
      rootEl.removeEventListener("click", onRootClick);
      rootEl.remove();
    },
  };
}
