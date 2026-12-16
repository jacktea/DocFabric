// 框架无关命令式文档对比挂载入口（@docfabric/kdoc-diff/vanilla，零 React 运行时）。
// 状态机、逐块依赖追踪缓存与键盘守卫均委托 @docfabric/kdoc-diff/core；
// 本层仅承担命令式 DOM 壳与按脏块/焦点/分组的增量 Patch。
import {
  attachKdocMermaid,
  escapeHtml,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  createDiffViewerController,
  outlineToneIndicator,
  type DiffViewerChange,
  type DiffViewerSnapshot,
} from "../core/controller.ts";
import type { KdocBlockDiff, KdocDocumentDiffResult } from "../core/diff.ts";
import {
  renderSourceDiffHtml,
  type KdocDiffAssetRefs,
  type KdocDiffResolvedAssets,
} from "../core/diffRender.ts";
import { renderDiffIconHtml } from "../core/icons.ts";
import {
  shouldIgnoreStepShortcut,
  shouldYieldEscapeToExternalOverlay,
} from "../core/keyboardGuards.ts";
import type { DiffPreviewHostInput } from "../core/resourceResolve.ts";
import type {
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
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

function findAnchorElement(
  container: ParentNode,
  anchorId: string,
): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>(
    "[data-diff-anchor]",
  )) {
    if (el.getAttribute("data-diff-anchor") === anchorId) {
      return el;
    }
  }
  return null;
}

function collectAnchorElementMap(
  container: ParentNode,
): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  for (const el of container.querySelectorAll<HTMLElement>(
    "[data-diff-anchor]",
  )) {
    const id = el.getAttribute("data-diff-anchor");
    if (id !== null) map.set(id, el);
  }
  return map;
}

function findCollapseGroupElement(
  container: ParentNode,
  groupId: string,
): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>(
    "[data-diff-collapse-group]",
  )) {
    if (el.getAttribute("data-diff-collapse-group") === groupId) {
      return el;
    }
  }
  return null;
}

function renderSplitSideCellHtml(
  innerHtml: string | null,
  side: "left" | "right",
  missingInSideLabel: string,
): string {
  if (innerHtml !== null) {
    return `<div class="kdoc-diff-split-cell kdoc-diff-split-${side}">${innerHtml}</div>`;
  }
  return `<div class="kdoc-diff-split-cell kdoc-diff-split-empty" aria-label="${escapeHtml(
    missingInSideLabel,
  )}"><span>${escapeHtml(missingInSideLabel)}</span></div>`;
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

  let destroyed = false;
  let bodyMermaidCleanup: () => void = () => {};
  const slotMermaidCleanups = new Map<string, () => void>();
  let cleanupExtraView: (() => void) | null = null;

  const controller = createDiffViewerController<KdocDiffVanillaExtraView>(
    initialOptions,
    {
      autoSideEffects: true,
      initialWidth: win ? win.innerWidth : 1280,
    },
  );

  const cleanupAllMermaid = () => {
    bodyMermaidCleanup();
    bodyMermaidCleanup = () => {};
    for (const fn of slotMermaidCleanups.values()) {
      fn();
    }
    slotMermaidCleanups.clear();
  };

  const attachMermaidOnSlot = (slotEl: ParentNode, anchorId: string) => {
    const prev = slotMermaidCleanups.get(anchorId);
    if (prev) prev();
    slotMermaidCleanups.set(anchorId, attachKdocMermaid(slotEl));
  };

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
    const el = findAnchorElement(rootEl, anchorId);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const buildOutlineHtml = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ): string => {
    const { labels, diffResult, focusedAnchorId } = snap;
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

  const renderUnifiedBlockSlotHtml = (
    block: KdocBlockDiff,
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ): string => {
    const focusedCls =
      snap.focusedAnchorId === block.anchorId ? " is-diff-focused" : "";
    const inner = controller.blockCache.renderUnified(
      block,
      snap.renderOptions,
    );
    return `<div data-diff-anchor="${escapeHtml(block.anchorId)}" class="kdoc-diff-slot${focusedCls}">${inner}</div>`;
  };

  const renderSplitBlockRowHtml = (
    block: KdocBlockDiff,
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ): string => {
    const rendered = controller.blockCache.renderSplit(
      block,
      snap.renderOptions,
    );
    const focusedCls =
      snap.focusedAnchorId === block.anchorId ? " is-diff-focused" : "";
    const leftCell = renderSplitSideCellHtml(
      rendered.left,
      "left",
      snap.labels.missingInSide,
    );
    const rightCell = renderSplitSideCellHtml(
      rendered.right,
      "right",
      snap.labels.missingInSide,
    );
    return `<div data-diff-anchor="${escapeHtml(block.anchorId)}" class="kdoc-diff-split-row${focusedCls}">${leftCell}${rightCell}</div>`;
  };

  const renderBlocksHtml = (
    blocks: readonly KdocBlockDiff[],
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ): string => {
    if (snap.effectiveViewMode === "split") {
      return blocks
        .map((block) => renderSplitBlockRowHtml(block, snap))
        .join("");
    }
    return blocks
      .map((block) => renderUnifiedBlockSlotHtml(block, snap))
      .join("");
  };

  const renderBodyFull = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ) => {
    if (destroyed) return;
    cleanupAllMermaid();
    if (cleanupExtraView) {
      cleanupExtraView();
      cleanupExtraView = null;
    }

    const {
      labels,
      activeExtraView,
      effectiveViewMode,
      diffResult,
      sourceDiff,
      expandedSourceHunks,
      expandedContextGroups,
      normalizedLeft,
      normalizedRight,
    } = snap;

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
        `<div class="kdoc-diff-empty-banner" role="status">${escapeHtml(snap.emptyCopy)}</div>`,
      );
    }

    if (effectiveViewMode === "source" && sourceDiff) {
      const notice = sourceDiff.truncated
        ? `<div class="kdoc-diff-notice" role="status">${renderDiffIconHtml("info", 15)}<span>${escapeHtml(labels.sourceTruncatedNotice)}</span></div>`
        : "";
      parts.push(
        `<div class="kdoc-diff-source-view" data-diff-source-view="">${notice}<div data-diff-source-html="">${renderSourceDiffHtml(sourceDiff, expandedSourceHunks)}</div></div>`,
      );
    } else if (effectiveViewMode === "unified") {
      const slotsHtml = diffResult.segments
        .map((seg) => {
          if (seg.kind === "collapsed" && !expandedContextGroups.has(seg.id)) {
            return `<div class="kdoc-diff-context-fold" data-diff-collapse-group="${escapeHtml(seg.id)}"><button type="button" data-variant="ghost" data-size="xs" class="kdoc-diff-btn kdoc-diff-context-fold-btn" data-diff-expand-context="${escapeHtml(seg.id)}">${escapeHtml(labels.expandContextBlocks(seg.count))}</button></div>`;
          }
          const blocksToRender =
            seg.kind === "collapsed" ? seg.blocks : [seg.block];
          return renderBlocksHtml(blocksToRender, snap);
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
          return renderBlocksHtml(blocksToRender, snap);
        })
        .join("");

      parts.push(
        `<div class="kdoc-diff-split-view" data-diff-split-view=""><div class="kdoc-diff-split-header"><div class="kdoc-diff-split-col-title">${escapeHtml(normalizedLeft.label)}</div><div class="kdoc-diff-split-col-title">${escapeHtml(normalizedRight.label)}</div></div><div class="kdoc-diff-split-grid">${rowsHtml}</div></div>`,
      );
    }

    bodyEl.innerHTML = parts.join("");
    bodyMermaidCleanup = attachKdocMermaid(bodyEl);
  };

  const syncOutlineDom = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ) => {
    const toggleBtn = toolbarEl.querySelector<HTMLElement>(
      "[data-diff-outline-toggle]",
    );
    if (toggleBtn) {
      toggleBtn.setAttribute(
        "data-variant",
        snap.outlineOpen ? "secondary" : "outline",
      );
      toggleBtn.setAttribute(
        "aria-expanded",
        snap.outlineOpen ? "true" : "false",
      );
    }

    const existingPopover = toolbarEl.querySelector<HTMLElement>(
      ".kdoc-diff-toc-popover",
    );
    if (!snap.activeExtraView && snap.outlineOpen) {
      const outlineHtml = buildOutlineHtml(snap);
      if (snap.isWideTocDock) {
        existingPopover?.remove();
        tocSidebarEl.hidden = false;
        tocSidebarEl.innerHTML = outlineHtml;
      } else {
        tocSidebarEl.hidden = true;
        tocSidebarEl.innerHTML = "";
        if (existingPopover) {
          existingPopover.innerHTML = outlineHtml;
        } else {
          const popover = doc.createElement("div");
          popover.className = "kdoc-diff-toc-popover";
          popover.innerHTML = outlineHtml;
          toolbarEl.append(popover);
        }
      }
    } else {
      existingPopover?.remove();
      tocSidebarEl.hidden = true;
      tocSidebarEl.innerHTML = "";
    }
  };

  const renderChromeAndBody = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
  ) => {
    if (destroyed) return;
    const {
      labels,
      activeViewId,
      isControlledFullscreen,
      resolvedFullscreen,
      activeExtraView,
      effectiveViewMode,
      showNarrowSplitFallback,
      showCompactSplitHint,
      diffResult,
      hasCollapsibleContext,
      isWideTocDock,
      stepperDisplayIndex,
      expandAllContext,
      outlineOpen,
      normalizedLeft,
      normalizedRight,
    } = snap;

    const rootClasses = [
      "kdoc-diff",
      resolvedFullscreen && !isControlledFullscreen
        ? "kdoc-diff-fullscreen"
        : "",
      resolvedFullscreen && isControlledFullscreen
        ? "kdoc-diff-host-fullscreen"
        : "",
      snap.className ?? "",
    ]
      .filter(Boolean)
      .join(" ");
    rootEl.className = rootClasses;
    rootEl.setAttribute("data-view-mode", effectiveViewMode);
    rootEl.setAttribute(
      "data-fullscreen",
      resolvedFullscreen ? "true" : "false",
    );
    if (snap.theme) {
      rootEl.setAttribute("data-kdoc-diff-theme", snap.theme);
    } else {
      rootEl.removeAttribute("data-kdoc-diff-theme");
    }

    if (resolvedFullscreen && !isControlledFullscreen) {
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
    const extraTabsHtml = (snap.headerExtraViews ?? [])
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
        ? `<div class="kdoc-diff-toc-popover">${buildOutlineHtml(snap)}</div>`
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
      tocSidebarEl.innerHTML = buildOutlineHtml(snap);
    } else {
      tocSidebarEl.hidden = true;
      tocSidebarEl.innerHTML = "";
    }

    renderBodyFull(snap);
  };

  const patchDirtyBlocks = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
    dirtyAnchorIds: readonly string[],
  ) => {
    if (
      snap.activeExtraView ||
      (snap.effectiveViewMode !== "unified" &&
        snap.effectiveViewMode !== "split")
    ) {
      return;
    }
    if (dirtyAnchorIds.length === 0) return;

    const dirtySet = new Set(dirtyAnchorIds);
    const anchorEls = collectAnchorElementMap(bodyEl);

    for (const block of snap.visibleBlocks) {
      if (!dirtySet.has(block.anchorId)) continue;
      const slotEl = anchorEls.get(block.anchorId);
      if (!slotEl) {
        renderBodyFull(snap);
        return;
      }
      if (snap.effectiveViewMode === "unified") {
        const rendered = controller.blockCache.renderUnifiedWithChange(
          block,
          snap.renderOptions,
        );
        if (!rendered.changed) continue;
        slotEl.innerHTML = rendered.value;
        attachMermaidOnSlot(slotEl, block.anchorId);
      } else {
        const rendered = controller.blockCache.renderSplitWithChange(
          block,
          snap.renderOptions,
        );
        if (!rendered.changed) continue;
        const leftCell = renderSplitSideCellHtml(
          rendered.value.left,
          "left",
          snap.labels.missingInSide,
        );
        const rightCell = renderSplitSideCellHtml(
          rendered.value.right,
          "right",
          snap.labels.missingInSide,
        );
        slotEl.innerHTML = `${leftCell}${rightCell}`;
        attachMermaidOnSlot(slotEl, block.anchorId);
      }
    }
  };

  const patchContextGroup = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
    groupId: string,
  ): boolean => {
    if (
      snap.activeExtraView ||
      (snap.effectiveViewMode !== "unified" &&
        snap.effectiveViewMode !== "split")
    ) {
      return false;
    }
    const foldEl = findCollapseGroupElement(bodyEl, groupId);
    const seg = snap.diffResult.segments.find(
      (s) => s.kind === "collapsed" && s.id === groupId,
    );
    if (!foldEl || !seg || seg.kind !== "collapsed") {
      renderBodyFull(snap);
      return false;
    }
    const tmp = doc.createElement("div");
    tmp.innerHTML = renderBlocksHtml(seg.blocks, snap);
    const inserted = Array.from(tmp.children) as HTMLElement[];
    foldEl.replaceWith(...inserted);
    for (const child of inserted) {
      const anchorId = child.getAttribute("data-diff-anchor");
      if (anchorId) {
        attachMermaidOnSlot(child, anchorId);
      }
    }
    return true;
  };

  const patchFocus = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
    change: Extract<DiffViewerChange, { kind: "focus" }>,
  ) => {
    if (change.expandedContextGroupId) {
      patchContextGroup(snap, change.expandedContextGroupId);
    }
    const anchorEls = collectAnchorElementMap(bodyEl);
    if (
      change.prevFocusedAnchorId &&
      change.prevFocusedAnchorId !== change.nextFocusedAnchorId
    ) {
      anchorEls
        .get(change.prevFocusedAnchorId)
        ?.classList.remove("is-diff-focused");
    }
    if (change.nextFocusedAnchorId) {
      anchorEls
        .get(change.nextFocusedAnchorId)
        ?.classList.add("is-diff-focused");
    }

    const counterEl = toolbarEl.querySelector<HTMLElement>(
      "[data-diff-step-counter]",
    );
    if (counterEl) {
      counterEl.textContent = `${snap.stepperDisplayIndex} / ${snap.diffResult.changedBlockIds.length}`;
    }

    if (change.outlineChanged) {
      syncOutlineDom(snap);
    } else {
      for (const tocBtn of rootEl.querySelectorAll<HTMLElement>(
        "[data-diff-toc-anchor]",
      )) {
        const isCurrent =
          tocBtn.getAttribute("data-diff-toc-anchor") === snap.focusedAnchorId;
        tocBtn.classList.toggle("is-active", isCurrent);
        if (isCurrent) {
          tocBtn.setAttribute("aria-current", "location");
        } else {
          tocBtn.removeAttribute("aria-current");
        }
      }
    }
  };

  const patchSource = (snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>) => {
    if (
      snap.activeExtraView ||
      snap.effectiveViewMode !== "source" ||
      !snap.sourceDiff
    ) {
      renderBodyFull(snap);
      return;
    }
    const sourceHost = bodyEl.querySelector<HTMLElement>(
      "[data-diff-source-html]",
    );
    if (!sourceHost) {
      renderBodyFull(snap);
      return;
    }
    sourceHost.innerHTML = renderSourceDiffHtml(
      snap.sourceDiff,
      snap.expandedSourceHunks,
    );
  };

  const applyChange = (
    snap: DiffViewerSnapshot<KdocDiffVanillaExtraView>,
    change: DiffViewerChange,
  ) => {
    if (destroyed) return;
    switch (change.kind) {
      case "none":
        return;
      case "blocks":
        patchDirtyBlocks(snap, change.dirtyAnchorIds);
        return;
      case "context-group":
        patchContextGroup(snap, change.groupId);
        return;
      case "focus":
        patchFocus(snap, change);
        return;
      case "outline":
        syncOutlineDom(snap);
        return;
      case "source":
        patchSource(snap);
        return;
      case "full":
        renderChromeAndBody(snap);
        return;
    }
  };

  const unsubscribe = controller.subscribe((snap, change) => {
    applyChange(snap, change);
  });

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
      if (mode) controller.setViewMode(mode);
      return;
    }

    if (el.closest("[data-diff-toggle-collapse]")) {
      controller.toggleAllContext();
      return;
    }

    const stepBtn = el.closest<HTMLElement>("[data-diff-step]");
    if (stepBtn) {
      const dir = stepBtn.getAttribute("data-diff-step");
      const change = controller.stepChange(dir === "prev" ? -1 : 1);
      if (change.kind === "focus" && change.scrollAnchorId) {
        const anchorId = change.scrollAnchorId;
        scheduleRaf(() => scrollToAnchor(anchorId));
      }
      return;
    }

    if (el.closest("[data-diff-outline-toggle]")) {
      controller.toggleOutline();
      return;
    }

    if (el.closest("[data-diff-outline-close]")) {
      controller.setOutlineOpen(false);
      return;
    }

    if (el.closest("[data-diff-fullscreen-toggle]")) {
      controller.toggleFullscreen();
      measureWidth();
      return;
    }

    const tocAnchorBtn = el.closest<HTMLElement>("[data-diff-toc-anchor]");
    if (tocAnchorBtn) {
      const anchorId = tocAnchorBtn.getAttribute("data-diff-toc-anchor");
      const collapseGroupId =
        tocAnchorBtn.getAttribute("data-diff-toc-collapse") ?? undefined;
      if (anchorId) {
        const change = controller.selectTocAnchor(anchorId, collapseGroupId);
        if (change.kind === "focus" && change.scrollAnchorId) {
          const targetId = change.scrollAnchorId;
          scheduleRaf(() => scrollToAnchor(targetId));
        }
      }
      return;
    }

    const expandCtxBtn = el.closest<HTMLElement>("[data-diff-expand-context]");
    if (expandCtxBtn) {
      const id = expandCtxBtn.getAttribute("data-diff-expand-context");
      if (id) controller.expandContextGroup(id);
      return;
    }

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
  };

  rootEl.addEventListener("click", onRootClick);

  const measureWidth = () => {
    if (destroyed) return;
    const rectWidth = rootEl.getBoundingClientRect?.().width ?? 0;
    const winWidth = win ? win.innerWidth : 1280;
    const next = rectWidth > 0 ? rectWidth : winWidth;
    controller.setContainerWidth(next);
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
        controller.setContainerWidth(entryWidth);
      } else {
        measureWidth();
      }
    });
    resizeObserver.observe(rootEl);
  }
  win?.addEventListener("resize", measureWidth);

  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (destroyed || !controller.getSnapshot().resolvedFullscreen) return;
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (shouldYieldEscapeToExternalOverlay(rootEl, doc)) return;
    event.preventDefault();
    event.stopPropagation();
    controller.setFullscreen(false);
    measureWidth();
    scheduleRaf(() => {
      const fsBtn = toolbarEl.querySelector<HTMLButtonElement>(
        "[data-diff-fullscreen-toggle]",
      );
      fsBtn?.focus();
    });
  };

  const onKeyDownBubble = (event: KeyboardEvent) => {
    if (destroyed) return;
    if (shouldIgnoreStepShortcut(event, rootEl, doc)) return;
    if (controller.getSnapshot().diffResult.changedBlockIds.length === 0) {
      return;
    }
    event.preventDefault();
    const change = controller.stepChange(event.key === "j" ? 1 : -1);
    if (change.kind === "focus" && change.scrollAnchorId) {
      const targetId = change.scrollAnchorId;
      scheduleRaf(() => scrollToAnchor(targetId));
    }
  };

  win?.addEventListener("keydown", onKeyDownCapture, true);
  win?.addEventListener("keydown", onKeyDownBubble);

  // 初始测量并首屏全量渲染
  const initialRectWidth = rootEl.getBoundingClientRect?.().width ?? 0;
  if (initialRectWidth > 0) {
    controller.setContainerWidth(initialRectWidth);
  }
  renderChromeAndBody(controller.getSnapshot());

  return {
    update(nextOptions) {
      if (destroyed) return;
      controller.update(nextOptions);
    },
    setViewMode(mode) {
      if (destroyed) return;
      controller.setViewMode(mode);
    },
    setFullscreen(open) {
      if (destroyed) return;
      controller.setFullscreen(open);
      measureWidth();
    },
    getStats() {
      return { ...controller.getSnapshot().diffResult.stats };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      controller.destroy();
      cleanupAllMermaid();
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
