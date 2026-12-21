import {
  resolveImageSrcPolicy,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import { KdocDiffBlockRenderCache } from "./blockRenderCache.ts";
import {
  buildKdocDocumentDiff,
  type KdocBlockDiff,
  type KdocDiffOutlineItem,
  type KdocDocumentDiffResult,
} from "./diff.ts";
import type {
  KdocDiffAssetRefs,
  KdocDiffRenderOptions,
  KdocDiffResolvedAssets,
} from "./diffRender.ts";
import { normalizeDiffInput } from "./inputNormalize.ts";
import {
  buildKdocSourceDiff,
  type KdocSourceDiffResult,
} from "./kdocToMarkdown.ts";
import { kdocDiffUiLabels, type KdocDiffUiLabels } from "./labels.ts";
import {
  resolveDiffAssets,
  unwrapPreviewHost,
  type DiffPreviewHostInput,
} from "./resourceResolve.ts";
import type {
  JSONContent,
  KdocDiffInteractionMode,
  KdocDiffMergeChoice,
  KdocDiffMergeDecisions,
  KdocDiffSideInput,
  KdocDiffTheme,
  KdocDiffViewMode,
  NormalizedDiffSide,
} from "./types.ts";

export const NARROW_SPLIT_BREAKPOINT = 768;
export const COMPACT_SPLIT_HINT_BREAKPOINT = 1040;

const DEFAULT_CONTAINER_WIDTH = 1280;
const EMPTY_RESOLVED_ASSETS: KdocDiffResolvedAssets = Object.freeze({});

export function outlineToneIndicator(item: KdocDiffOutlineItem): string {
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

export interface DiffViewerBaseExtraView {
  id: string;
  label: string;
}

export interface DiffViewerMergeStats {
  readonly total: number;
  readonly leftCount: number;
  readonly rightCount: number;
  readonly undecidedCount: number;
}

export interface DiffViewerOptions<
  TExtraView extends DiffViewerBaseExtraView = DiffViewerBaseExtraView,
> extends KdocImageSrcPolicy {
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
  defaultViewMode?: KdocDiffViewMode;
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  enableSimilarityMatch?: boolean;
  collapseUnchanged?: boolean;
  headerExtraViews?: readonly TExtraView[];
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

export type DiffBlockDirtyReason =
  "tableRows" | "codeLines" | "tabs" | "snippets" | "assets";

export type DiffViewerChange =
  | { readonly kind: "none" }
  | {
      readonly kind: "blocks";
      readonly dirtyAnchorIds: readonly string[];
      readonly reason: DiffBlockDirtyReason;
    }
  | {
      readonly kind: "context-group";
      readonly groupId: string;
      readonly scrollAnchorId?: string;
    }
  | {
      readonly kind: "focus";
      readonly prevFocusedAnchorId: string | null;
      readonly nextFocusedAnchorId: string | null;
      readonly scrollAnchorId?: string;
      readonly expandedContextGroupId?: string;
      readonly outlineChanged?: boolean;
      readonly hasVisualChange: boolean;
    }
  | { readonly kind: "outline" }
  | { readonly kind: "source" }
  | { readonly kind: "merge"; readonly anchorId?: string }
  | { readonly kind: "full"; readonly scrollAnchorId?: string };

export interface DiffViewerSnapshot<
  TExtraView extends DiffViewerBaseExtraView = DiffViewerBaseExtraView,
> {
  readonly mode: KdocDiffInteractionMode;
  readonly decisions: KdocDiffMergeDecisions;
  readonly mergeStats: DiffViewerMergeStats;
  readonly viewModeProp: string | undefined;
  readonly isFullscreenProp: boolean | undefined;
  readonly fullscreenMode: "internal" | "controlled";
  readonly theme: KdocDiffTheme | undefined;
  readonly className: string | undefined;
  readonly headerExtraViews: readonly TExtraView[] | undefined;
  readonly labels: KdocDiffUiLabels;
  readonly emptyCopy: string;
  readonly effectiveLocale: string | undefined;
  readonly effectiveImageSourceMode: KdocImageSourceMode;
  readonly normalizedLeft: NormalizedDiffSide;
  readonly normalizedRight: NormalizedDiffSide;
  readonly diffResult: KdocDocumentDiffResult;
  readonly sourceDiff: KdocSourceDiffResult | null;
  readonly activeViewId: string;
  readonly activeExtraView: TExtraView | null;
  readonly isControlledFullscreen: boolean;
  readonly resolvedFullscreen: boolean;
  readonly isNarrowViewport: boolean;
  readonly effectiveViewMode: string;
  readonly showNarrowSplitFallback: boolean;
  readonly showCompactSplitHint: boolean;
  readonly hasCollapsibleContext: boolean;
  readonly isWideTocDock: boolean;
  readonly stepperDisplayIndex: number;
  readonly expandAllContext: boolean;
  readonly expandedContextGroups: ReadonlySet<string>;
  readonly expandedTableRowGroups: ReadonlySet<string>;
  readonly expandedCodeLineGroups: ReadonlySet<string>;
  readonly expandedSourceHunks: ReadonlySet<string>;
  readonly selectedTabs: ReadonlyMap<string, number>;
  readonly expandedAllTabs: ReadonlySet<string>;
  readonly expandedSnippets: ReadonlySet<string>;
  readonly outlineOpen: boolean;
  readonly activeChangeIndex: number;
  readonly focusedAnchorId: string | null;
  readonly containerWidth: number;
  readonly resolvedAssets: KdocDiffResolvedAssets;
  readonly renderOptions: KdocDiffRenderOptions;
  readonly visibleBlocks: readonly KdocBlockDiff[];
}

export interface DiffViewerControllerConfig {
  /** Whether mutating updates automatically run side effects (warnings & asset resolution). */
  autoSideEffects?: boolean;
  initialWidth?: number;
}

export type DiffViewerListener<
  TExtraView extends DiffViewerBaseExtraView = DiffViewerBaseExtraView,
> = (
  snapshot: DiffViewerSnapshot<TExtraView>,
  change: DiffViewerChange,
) => void;

export interface DiffViewerController<
  TExtraView extends DiffViewerBaseExtraView = DiffViewerBaseExtraView,
> {
  readonly blockCache: KdocDiffBlockRenderCache;
  getSnapshot(): DiffViewerSnapshot<TExtraView>;
  subscribe(listener: DiffViewerListener<TExtraView>): () => void;
  /** Pure option sync (no side effects, no listener broadcast); safe during React render. */
  syncOptions(nextOptions: DiffViewerOptions<TExtraView>): DiffViewerChange;
  /** Partial or full option update; notifies listeners and runs autoSideEffects if enabled. */
  update(nextOptions: Partial<DiffViewerOptions<TExtraView>>): DiffViewerChange;
  flushImportWarnings(): void;
  syncAssets(): void;
  abortAssets(): void;
  setViewMode(mode: string): DiffViewerChange;
  setFullscreen(open: boolean): DiffViewerChange;
  toggleFullscreen(): DiffViewerChange;
  toggleAllContext(): DiffViewerChange;
  expandContextGroup(groupId: string): DiffViewerChange;
  stepChange(delta: 1 | -1): DiffViewerChange;
  focusAnchor(anchorId: string, collapseGroupId?: string): DiffViewerChange;
  selectTocAnchor(anchorId: string, collapseGroupId?: string): DiffViewerChange;
  setOutlineOpen(open: boolean): DiffViewerChange;
  toggleOutline(): DiffViewerChange;
  expandTableRows(groupId: string): DiffViewerChange;
  expandCodeLines(groupId: string): DiffViewerChange;
  expandSourceHunk(hunkId: string): DiffViewerChange;
  selectTab(blockAnchor: string, tabIndex: number): DiffViewerChange;
  toggleExpandAllTabs(blockAnchor: string): DiffViewerChange;
  toggleSnippet(blockAnchor: string): DiffViewerChange;
  setMergeDecision(
    anchorId: string,
    choice: KdocDiffMergeChoice,
  ): DiffViewerChange;
  setAllMergeDecisions(choice: KdocDiffMergeChoice): DiffViewerChange;
  setContainerWidth(width: number): DiffViewerChange;
  destroy(): void;
}

function collectionSize(
  val: ReadonlyMap<unknown, unknown> | Record<string, unknown> | undefined,
): number {
  if (!val) return 0;
  if (val instanceof Map) return val.size;
  return Object.keys(val).length;
}

function isResolvedAssetsEmpty(assets: KdocDiffResolvedAssets): boolean {
  return (
    collectionSize(assets.images) === 0 &&
    collectionSize(assets.drawings) === 0 &&
    collectionSize(assets.attachments) === 0 &&
    collectionSize(assets.snippets) === 0 &&
    collectionSize(assets.snippetDiffs) === 0 &&
    collectionSize(assets.documents) === 0
  );
}

function collectVisibleBlocks(
  diffResult: KdocDocumentDiffResult,
  expandedContextGroups: ReadonlySet<string>,
): readonly KdocBlockDiff[] {
  const out: KdocBlockDiff[] = [];
  for (const seg of diffResult.segments) {
    if (seg.kind === "collapsed") {
      if (expandedContextGroups.has(seg.id)) {
        out.push(...seg.blocks);
      }
    } else {
      out.push(seg.block);
    }
  }
  return out;
}

export function createDiffViewerController<
  TExtraView extends DiffViewerBaseExtraView = DiffViewerBaseExtraView,
>(
  initialOptions: DiffViewerOptions<TExtraView>,
  config: DiffViewerControllerConfig = {},
): DiffViewerController<TExtraView> {
  const autoSideEffects = config.autoSideEffects ?? false;
  const blockCache = new KdocDiffBlockRenderCache();
  const listeners = new Set<DiffViewerListener<TExtraView>>();

  let destroyed = false;
  let opts: DiffViewerOptions<TExtraView> = { ...initialOptions };

  // 14 interactive states + resolvedAssets
  let internalViewMode: string = opts.defaultViewMode ?? "unified";
  let internalFullscreen = false;
  let internalDecisions: KdocDiffMergeDecisions = {};
  let expandAllContext = !(opts.collapseUnchanged ?? true);
  let expandedContextGroups = new Set<string>();
  let expandedTableRowGroups = new Set<string>();
  let expandedCodeLineGroups = new Set<string>();
  let expandedSourceHunks = new Set<string>();
  let selectedTabs = new Map<string, number>();
  let expandedAllTabs = new Set<string>();
  let expandedSnippets = new Set<string>();
  let outlineOpen = false;
  let activeChangeIndex = -1;
  let focusedAnchorId: string | null = null;
  let containerWidth =
    config.initialWidth && config.initialWidth > 0
      ? config.initialWidth
      : DEFAULT_CONTAINER_WIDTH;
  let resolvedAssets: KdocDiffResolvedAssets = EMPTY_RESOLVED_ASSETS;

  // Normalization / Diff / SourceDiff / Warning / Asset memo keys
  let prevCollapseProp: boolean | undefined = opts.collapseUnchanged;
  let prevLeftInput: KdocDiffSideInput | undefined = undefined;
  let prevLeftAdapter: KdocResourceAdapter | null | undefined = undefined;
  let prevLeftImageMode: KdocImageSourceMode | undefined = undefined;
  let prevLeftPolicyKey: string | undefined = undefined;
  let prevRightInput: KdocDiffSideInput | undefined = undefined;
  let prevRightAdapter: KdocResourceAdapter | null | undefined = undefined;
  let prevRightImageMode: KdocImageSourceMode | undefined = undefined;
  let prevRightPolicyKey: string | undefined = undefined;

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

  let prevBlocksLeftRef: JSONContent[] | undefined = undefined;
  let prevBlocksRightRef: JSONContent[] | undefined = undefined;
  let prevDiffSimilarity: boolean | undefined = undefined;
  let prevDiffCollapseUnchanged: boolean | undefined = undefined;
  let diffResult: KdocDocumentDiffResult = buildKdocDocumentDiff([], [], {
    collapseUnchanged: true,
  });

  let cachedSourceLeft: JSONContent[] | undefined = undefined;
  let cachedSourceRight: JSONContent[] | undefined = undefined;
  let cachedSourceCollapse: boolean | undefined = undefined;
  let cachedSourceLocale: string | undefined = undefined;
  let cachedSourceResult: KdocSourceDiffResult | null = null;

  let prevHighlightedId: string | null | undefined = undefined;

  let emittedLeftWarnings: readonly KdocHtmlImportWarning[] | null = null;
  let emittedRightWarnings: readonly KdocHtmlImportWarning[] | null = null;

  let lastAssetKey: {
    leftBlocks: JSONContent[];
    rightBlocks: JSONContent[];
    resourceAdapter: KdocResourceAdapter | null | undefined;
    previewHost: DiffPreviewHostInput;
    resolveAssets:
      | ((refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>)
      | undefined;
    effectiveLocale: string | undefined;
  } | null = null;
  let assetsAbortController: AbortController | null = null;
  let releaseAssets: () => void = () => {};

  const computeEffectiveLocale = (): string | undefined => {
    const hostInstance = unwrapPreviewHost(opts.previewHost);
    return opts.locale ?? hostInstance?.locale;
  };

  const computeEffectiveImageSourceMode = (): KdocImageSourceMode => {
    const hostInstance = unwrapPreviewHost(opts.previewHost);
    return (
      opts.imageSourceMode ??
      opts.resourceAdapter?.imageSourceMode ??
      (hostInstance ? "asset-only" : "external-allowed")
    );
  };

  const computeEffectiveImageSrcPolicy = (): KdocImageSrcPolicy =>
    resolveImageSrcPolicy(opts, opts.resourceAdapter);

  const computeImagePolicyKey = (policy: KdocImageSrcPolicy): string =>
    JSON.stringify({
      allowLoopbackHttp: policy.allowLoopbackHttp ?? false,
      allowedImageSchemes: policy.allowedImageSchemes ?? [],
    });

  const computeResolvedMode = (): KdocDiffInteractionMode =>
    opts.mode === "merge" ? "merge" : "review";

  const computeResolvedDecisions = (): KdocDiffMergeDecisions =>
    opts.decisions ?? internalDecisions;

  const computeMergeStats = (
    decisions: KdocDiffMergeDecisions,
  ): DiffViewerMergeStats => {
    const changedIds = diffResult.changedBlockIds;
    let leftCount = 0;
    let rightCount = 0;
    let undecidedCount = 0;
    for (const id of changedIds) {
      const choice = decisions[id];
      if (choice === "left") leftCount += 1;
      else if (choice === "right") rightCount += 1;
      else undecidedCount += 1;
    }
    return {
      total: changedIds.length,
      leftCount,
      rightCount,
      undecidedCount,
    };
  };

  let currentRenderOptions: KdocDiffRenderOptions = {
    expandedTableRowGroups,
    expandedCodeLineGroups,
    selectedTabs,
    expandedAllTabs,
    expandedSnippets,
    resolvedAssets,
    resourceAdapter: opts.resourceAdapter,
    imageSourceMode: computeEffectiveImageSourceMode(),
    ...computeEffectiveImageSrcPolicy(),
    locale: computeEffectiveLocale(),
  };

  const rebuildRenderOptions = () => {
    currentRenderOptions = {
      expandedTableRowGroups,
      expandedCodeLineGroups,
      selectedTabs,
      expandedAllTabs,
      expandedSnippets,
      resolvedAssets,
      resourceAdapter: opts.resourceAdapter,
      imageSourceMode: computeEffectiveImageSourceMode(),
      ...computeEffectiveImageSrcPolicy(),
      locale: computeEffectiveLocale(),
    };
  };

  const buildSnapshot = (): DiffViewerSnapshot<TExtraView> => {
    const mode = computeResolvedMode();
    const decisions = computeResolvedDecisions();
    const mergeStats = computeMergeStats(decisions);
    const effectiveLocale = computeEffectiveLocale();
    const effectiveImageSourceMode = computeEffectiveImageSourceMode();
    const labels = kdocDiffUiLabels(effectiveLocale);
    const activeViewId = opts.viewMode ?? internalViewMode;
    const isControlledFullscreen =
      opts.fullscreenMode === "controlled" || opts.isFullscreen !== undefined;
    const resolvedFullscreen = isControlledFullscreen
      ? Boolean(opts.isFullscreen)
      : internalFullscreen;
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
    const hasCollapsibleContext =
      diffResult.stats.collapsedBlocks > 0 || expandAllContext;
    const isWideTocDock =
      resolvedFullscreen || containerWidth >= COMPACT_SPLIT_HINT_BREAKPOINT;
    const changedIds = diffResult.changedBlockIds;
    const stepperDisplayIndex =
      changedIds.length === 0 ? 0 : Math.max(0, activeChangeIndex + 1);

    let sourceDiff: KdocSourceDiffResult | null = null;
    if (!activeExtraView && effectiveViewMode === "source") {
      if (
        cachedSourceResult === null ||
        cachedSourceLeft !== normalizedLeft.blocks ||
        cachedSourceRight !== normalizedRight.blocks ||
        cachedSourceCollapse !== !expandAllContext ||
        cachedSourceLocale !== effectiveLocale
      ) {
        cachedSourceLeft = normalizedLeft.blocks;
        cachedSourceRight = normalizedRight.blocks;
        cachedSourceCollapse = !expandAllContext;
        cachedSourceLocale = effectiveLocale;
        cachedSourceResult = buildKdocSourceDiff(
          normalizedLeft.blocks,
          normalizedRight.blocks,
          {
            collapseUnchanged: !expandAllContext,
            locale: effectiveLocale,
          },
        );
      }
      sourceDiff = cachedSourceResult;
    }

    const visibleBlocks =
      !activeExtraView &&
      (effectiveViewMode === "unified" || effectiveViewMode === "split")
        ? collectVisibleBlocks(diffResult, expandedContextGroups)
        : [];

    return {
      mode,
      decisions,
      mergeStats,
      viewModeProp: opts.viewMode,
      isFullscreenProp: opts.isFullscreen,
      fullscreenMode: opts.fullscreenMode ?? "internal",
      theme: opts.theme,
      className: opts.className,
      headerExtraViews: opts.headerExtraViews,
      labels,
      emptyCopy: opts.emptyCopy ?? labels.emptyCopy,
      effectiveLocale,
      effectiveImageSourceMode,
      normalizedLeft,
      normalizedRight,
      diffResult,
      sourceDiff,
      activeViewId,
      activeExtraView,
      isControlledFullscreen,
      resolvedFullscreen,
      isNarrowViewport,
      effectiveViewMode,
      showNarrowSplitFallback,
      showCompactSplitHint,
      hasCollapsibleContext,
      isWideTocDock,
      stepperDisplayIndex,
      expandAllContext,
      expandedContextGroups,
      expandedTableRowGroups,
      expandedCodeLineGroups,
      expandedSourceHunks,
      selectedTabs,
      expandedAllTabs,
      expandedSnippets,
      outlineOpen,
      activeChangeIndex,
      focusedAnchorId,
      containerWidth,
      resolvedAssets,
      renderOptions: currentRenderOptions,
      visibleBlocks,
    };
  };

  let snapshot: DiffViewerSnapshot<TExtraView>;

  const syncOptionsInternal = (
    nextOptions: DiffViewerOptions<TExtraView>,
  ): DiffViewerChange => {
    const prevOpts = opts;
    opts = { ...nextOptions };

    let structuralChange = false;

    if (
      prevOpts.mode !== opts.mode ||
      prevOpts.decisions !== opts.decisions ||
      prevOpts.viewMode !== opts.viewMode ||
      prevOpts.isFullscreen !== opts.isFullscreen ||
      prevOpts.fullscreenMode !== opts.fullscreenMode ||
      prevOpts.theme !== opts.theme ||
      prevOpts.className !== opts.className ||
      prevOpts.emptyCopy !== opts.emptyCopy ||
      prevOpts.headerExtraViews !== opts.headerExtraViews ||
      prevOpts.locale !== opts.locale ||
      prevOpts.previewHost !== opts.previewHost ||
      prevOpts.enableSimilarityMatch !== opts.enableSimilarityMatch
    ) {
      structuralChange = true;
    }

    if (opts.collapseUnchanged !== prevCollapseProp) {
      prevCollapseProp = opts.collapseUnchanged;
      const nextExpandAll = !(opts.collapseUnchanged ?? true);
      if (nextExpandAll !== expandAllContext) {
        expandAllContext = nextExpandAll;
        structuralChange = true;
      }
    }

    const imageSourceMode = computeEffectiveImageSourceMode();
    const imageSrcPolicy = computeEffectiveImageSrcPolicy();
    const policyKey = computeImagePolicyKey(imageSrcPolicy);
    if (
      prevLeftInput !== opts.left ||
      prevLeftAdapter !== opts.resourceAdapter ||
      prevLeftImageMode !== imageSourceMode ||
      prevLeftPolicyKey !== policyKey
    ) {
      prevLeftInput = opts.left;
      prevLeftAdapter = opts.resourceAdapter;
      prevLeftImageMode = imageSourceMode;
      prevLeftPolicyKey = policyKey;
      normalizedLeft = normalizeDiffInput(opts.left, {
        side: "left",
        resourceAdapter: opts.resourceAdapter,
        imageSourceMode,
        ...imageSrcPolicy,
      });
      structuralChange = true;
    }

    if (
      prevRightInput !== opts.right ||
      prevRightAdapter !== opts.resourceAdapter ||
      prevRightImageMode !== imageSourceMode ||
      prevRightPolicyKey !== policyKey
    ) {
      prevRightInput = opts.right;
      prevRightAdapter = opts.resourceAdapter;
      prevRightImageMode = imageSourceMode;
      prevRightPolicyKey = policyKey;
      normalizedRight = normalizeDiffInput(opts.right, {
        side: "right",
        resourceAdapter: opts.resourceAdapter,
        imageSourceMode,
        ...imageSrcPolicy,
      });
      structuralChange = true;
    }

    const blocksChanged =
      prevBlocksLeftRef !== normalizedLeft.blocks ||
      prevBlocksRightRef !== normalizedRight.blocks;

    if (blocksChanged) {
      prevBlocksLeftRef = normalizedLeft.blocks;
      prevBlocksRightRef = normalizedRight.blocks;

      internalDecisions = {};
      expandedContextGroups = new Set();
      expandedTableRowGroups = new Set();
      expandedCodeLineGroups = new Set();
      expandedSourceHunks = new Set();
      selectedTabs = new Map();
      expandedAllTabs = new Set();
      expandedSnippets = new Set();
      resolvedAssets = EMPTY_RESOLVED_ASSETS;
      structuralChange = true;
    }

    const similarity = opts.enableSimilarityMatch ?? true;
    const collapseUnchanged = !expandAllContext;
    if (
      blocksChanged ||
      prevDiffSimilarity !== similarity ||
      prevDiffCollapseUnchanged !== collapseUnchanged
    ) {
      prevDiffSimilarity = similarity;
      prevDiffCollapseUnchanged = collapseUnchanged;
      diffResult = buildKdocDocumentDiff(
        normalizedLeft.blocks,
        normalizedRight.blocks,
        {
          enableSimilarityMatch: similarity,
          collapseUnchanged,
        },
      );
      structuralChange = true;
    }

    const changedIds = diffResult.changedBlockIds;
    if (changedIds.length === 0) {
      if (activeChangeIndex !== -1) {
        activeChangeIndex = -1;
        structuralChange = true;
      }
    } else if (activeChangeIndex >= changedIds.length) {
      activeChangeIndex = changedIds.length - 1;
      structuralChange = true;
    }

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
        if (
          match.collapseGroupId &&
          !expandedContextGroups.has(match.collapseGroupId)
        ) {
          const nextCtx = new Set(expandedContextGroups);
          nextCtx.add(match.collapseGroupId);
          expandedContextGroups = nextCtx;
        }
        focusedAnchorId = match.anchorId;
        const idx = changedIds.indexOf(match.anchorId);
        if (idx !== -1) activeChangeIndex = idx;
        structuralChange = true;
      }
    } else if (!opts.highlightedBlockId && prevHighlightedId) {
      prevHighlightedId = opts.highlightedBlockId;
    }

    const renderGlobalChanged =
      prevOpts.resourceAdapter !== opts.resourceAdapter ||
      prevLeftImageMode !== prevRightImageMode ||
      computeEffectiveImageSourceMode() !==
        currentRenderOptions.imageSourceMode ||
      computeImagePolicyKey(computeEffectiveImageSrcPolicy()) !==
        computeImagePolicyKey(currentRenderOptions) ||
      computeEffectiveLocale() !== currentRenderOptions.locale ||
      blocksChanged;

    if (renderGlobalChanged || !snapshot) {
      rebuildRenderOptions();
      structuralChange = true;
    }

    if (structuralChange || !snapshot) {
      snapshot = buildSnapshot();
      return { kind: "full" };
    }
    return { kind: "none" };
  };

  // Initial synchronous build (without running side effects before initial snapshot exists)
  syncOptionsInternal(initialOptions);
  snapshot = buildSnapshot();

  const notify = (change: DiffViewerChange) => {
    if (destroyed || change.kind === "none") return;
    for (const listener of [...listeners]) {
      listener(snapshot, change);
    }
  };

  const flushImportWarnings = () => {
    if (destroyed) return;
    if (
      normalizedLeft.warnings.length > 0 &&
      emittedLeftWarnings !== normalizedLeft.warnings
    ) {
      emittedLeftWarnings = normalizedLeft.warnings;
      opts.onImportWarnings?.("left", normalizedLeft.warnings);
    }
    if (
      normalizedRight.warnings.length > 0 &&
      emittedRightWarnings !== normalizedRight.warnings
    ) {
      emittedRightWarnings = normalizedRight.warnings;
      opts.onImportWarnings?.("right", normalizedRight.warnings);
    }
  };

  const syncAssets = () => {
    if (destroyed) return;
    const effectiveLocale = computeEffectiveLocale();
    if (
      lastAssetKey &&
      lastAssetKey.leftBlocks === normalizedLeft.blocks &&
      lastAssetKey.rightBlocks === normalizedRight.blocks &&
      lastAssetKey.resourceAdapter === opts.resourceAdapter &&
      lastAssetKey.previewHost === opts.previewHost &&
      lastAssetKey.resolveAssets === opts.resolveAssets &&
      lastAssetKey.effectiveLocale === effectiveLocale
    ) {
      return;
    }
    lastAssetKey = {
      leftBlocks: normalizedLeft.blocks,
      rightBlocks: normalizedRight.blocks,
      resourceAdapter: opts.resourceAdapter,
      previewHost: opts.previewHost,
      resolveAssets: opts.resolveAssets,
      effectiveLocale,
    };

    assetsAbortController?.abort();
    releaseAssets();
    releaseAssets = () => {};

    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    assetsAbortController = controller;

    void resolveDiffAssets(normalizedLeft.blocks, normalizedRight.blocks, {
      resourceAdapter: opts.resourceAdapter,
      previewHost: opts.previewHost,
      resolveAssets: opts.resolveAssets,
      locale: effectiveLocale,
      signal: controller?.signal,
    }).then((handle) => {
      if (destroyed || controller?.signal.aborted) {
        handle.release();
        return;
      }
      releaseAssets = handle.release;
      if (
        isResolvedAssetsEmpty(resolvedAssets) &&
        isResolvedAssetsEmpty(handle.assets)
      ) {
        return;
      }
      resolvedAssets = handle.assets;
      rebuildRenderOptions();
      const nextSnap = buildSnapshot();
      const mode = nextSnap.effectiveViewMode === "split" ? "split" : "unified";
      const dirtyAnchorIds =
        !nextSnap.activeExtraView &&
        (nextSnap.effectiveViewMode === "unified" ||
          nextSnap.effectiveViewMode === "split")
          ? blockCache.getDirtyAnchorIds(
              nextSnap.visibleBlocks,
              mode,
              currentRenderOptions,
            )
          : [];
      snapshot = nextSnap;
      notify({ kind: "blocks", dirtyAnchorIds, reason: "assets" });
    });
  };

  const abortAssets = () => {
    assetsAbortController?.abort();
    assetsAbortController = null;
    lastAssetKey = null;
    releaseAssets();
    releaseAssets = () => {};
  };

  if (autoSideEffects) {
    flushImportWarnings();
    syncAssets();
  }

  const commitBlockStateMutation = (
    reason: DiffBlockDirtyReason,
  ): DiffViewerChange => {
    rebuildRenderOptions();
    const nextSnap = buildSnapshot();
    const mode = nextSnap.effectiveViewMode === "split" ? "split" : "unified";
    const dirtyAnchorIds =
      !nextSnap.activeExtraView &&
      (nextSnap.effectiveViewMode === "unified" ||
        nextSnap.effectiveViewMode === "split")
        ? blockCache.getDirtyAnchorIds(
            nextSnap.visibleBlocks,
            mode,
            currentRenderOptions,
          )
        : [];
    snapshot = nextSnap;
    const change: DiffViewerChange = { kind: "blocks", dirtyAnchorIds, reason };
    notify(change);
    return change;
  };

  const applyFocusChange = (
    anchorId: string,
    collapseGroupId: string | undefined,
    extraOutlineClose: boolean,
    forcedChangeIndex?: number,
  ): DiffViewerChange => {
    const prevFocused = focusedAnchorId;
    let changed = extraOutlineClose;
    let expandedGroupId: string | undefined = undefined;

    if (collapseGroupId && !expandedContextGroups.has(collapseGroupId)) {
      const nextCtx = new Set(expandedContextGroups);
      nextCtx.add(collapseGroupId);
      expandedContextGroups = nextCtx;
      expandedGroupId = collapseGroupId;
      changed = true;
    }
    if (focusedAnchorId !== anchorId) {
      focusedAnchorId = anchorId;
      changed = true;
    }
    const nextIdx =
      forcedChangeIndex !== undefined
        ? forcedChangeIndex
        : diffResult.changedBlockIds.indexOf(anchorId);
    if (nextIdx !== -1 && activeChangeIndex !== nextIdx) {
      activeChangeIndex = nextIdx;
      changed = true;
    }

    if (changed) {
      snapshot = buildSnapshot();
    }
    const change: DiffViewerChange = {
      kind: "focus",
      prevFocusedAnchorId: prevFocused,
      nextFocusedAnchorId: focusedAnchorId,
      scrollAnchorId: anchorId,
      ...(expandedGroupId ? { expandedContextGroupId: expandedGroupId } : {}),
      ...(extraOutlineClose ? { outlineChanged: true } : {}),
      hasVisualChange: changed,
    };
    if (changed) {
      notify(change);
    }
    return change;
  };

  return {
    blockCache,

    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    syncOptions(nextOptions) {
      if (destroyed) return { kind: "none" };
      return syncOptionsInternal(nextOptions);
    },

    update(nextOptions) {
      if (destroyed) return { kind: "none" };
      const merged: DiffViewerOptions<TExtraView> = {
        ...opts,
        ...nextOptions,
      };
      const change = syncOptionsInternal(merged);
      if (autoSideEffects) {
        flushImportWarnings();
        syncAssets();
      }
      if (change.kind !== "none") {
        notify(change);
      }
      return change;
    },

    flushImportWarnings,
    syncAssets,
    abortAssets,

    setViewMode(mode) {
      if (destroyed) return { kind: "none" };
      let changed = false;
      if (opts.viewMode === undefined && internalViewMode !== mode) {
        internalViewMode = mode;
        changed = true;
      }
      opts.onViewModeChange?.(mode);
      if (!changed) {
        return { kind: "none" };
      }
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "full" };
      notify(change);
      return change;
    },

    setFullscreen(open) {
      if (destroyed) return { kind: "none" };
      let changed = false;
      if (!snapshot.isControlledFullscreen && internalFullscreen !== open) {
        internalFullscreen = open;
        changed = true;
      }
      opts.onFullscreenChange?.(open);
      if (!changed) {
        return { kind: "none" };
      }
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "full" };
      notify(change);
      return change;
    },

    toggleFullscreen() {
      return this.setFullscreen(!snapshot.resolvedFullscreen);
    },

    toggleAllContext() {
      if (destroyed) return { kind: "none" };
      const next = !expandAllContext;
      expandAllContext = next;
      if (!next) {
        expandedContextGroups = new Set();
      }
      diffResult = buildKdocDocumentDiff(
        normalizedLeft.blocks,
        normalizedRight.blocks,
        {
          enableSimilarityMatch: opts.enableSimilarityMatch ?? true,
          collapseUnchanged: !expandAllContext,
        },
      );
      prevDiffCollapseUnchanged = !expandAllContext;
      cachedSourceResult = null;
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "full" };
      notify(change);
      return change;
    },

    expandContextGroup(groupId) {
      if (destroyed || expandedContextGroups.has(groupId)) {
        return { kind: "none" };
      }
      const next = new Set(expandedContextGroups);
      next.add(groupId);
      expandedContextGroups = next;
      snapshot = buildSnapshot();
      const change: DiffViewerChange = {
        kind: "context-group",
        groupId,
      };
      notify(change);
      return change;
    },

    stepChange(delta) {
      if (destroyed) return { kind: "none" };
      const changedIds = diffResult.changedBlockIds;
      if (changedIds.length === 0) return { kind: "none" };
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
      return applyFocusChange(
        targetAnchorId,
        block?.collapseGroupId,
        false,
        nextIdx,
      );
    },

    focusAnchor(anchorId, collapseGroupId) {
      if (destroyed) return { kind: "none" };
      return applyFocusChange(anchorId, collapseGroupId, false);
    },

    selectTocAnchor(anchorId, collapseGroupId) {
      if (destroyed) return { kind: "none" };
      let outlineChanged = false;
      if (!snapshot.isWideTocDock && outlineOpen) {
        outlineOpen = false;
        outlineChanged = true;
      }
      return applyFocusChange(anchorId, collapseGroupId, outlineChanged);
    },

    setOutlineOpen(open) {
      if (destroyed || outlineOpen === open) return { kind: "none" };
      outlineOpen = open;
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "outline" };
      notify(change);
      return change;
    },

    toggleOutline() {
      return this.setOutlineOpen(!outlineOpen);
    },

    expandTableRows(groupId) {
      if (destroyed || expandedTableRowGroups.has(groupId)) {
        return { kind: "none" };
      }
      const next = new Set(expandedTableRowGroups);
      next.add(groupId);
      expandedTableRowGroups = next;
      return commitBlockStateMutation("tableRows");
    },

    expandCodeLines(groupId) {
      if (destroyed || expandedCodeLineGroups.has(groupId)) {
        return { kind: "none" };
      }
      const next = new Set(expandedCodeLineGroups);
      next.add(groupId);
      expandedCodeLineGroups = next;
      return commitBlockStateMutation("codeLines");
    },

    expandSourceHunk(hunkId) {
      if (destroyed || expandedSourceHunks.has(hunkId)) {
        return { kind: "none" };
      }
      const next = new Set(expandedSourceHunks);
      next.add(hunkId);
      expandedSourceHunks = next;
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "source" };
      notify(change);
      return change;
    },

    selectTab(blockAnchor, tabIndex) {
      if (destroyed || selectedTabs.get(blockAnchor) === tabIndex) {
        return { kind: "none" };
      }
      const next = new Map(selectedTabs);
      next.set(blockAnchor, tabIndex);
      selectedTabs = next;
      return commitBlockStateMutation("tabs");
    },

    toggleExpandAllTabs(blockAnchor) {
      if (destroyed) return { kind: "none" };
      const next = new Set(expandedAllTabs);
      if (next.has(blockAnchor)) next.delete(blockAnchor);
      else next.add(blockAnchor);
      expandedAllTabs = next;
      return commitBlockStateMutation("tabs");
    },

    toggleSnippet(blockAnchor) {
      if (destroyed) return { kind: "none" };
      const next = new Set(expandedSnippets);
      if (next.has(blockAnchor)) next.delete(blockAnchor);
      else next.add(blockAnchor);
      expandedSnippets = next;
      return commitBlockStateMutation("snippets");
    },

    setMergeDecision(anchorId, choice) {
      if (destroyed || !anchorId) return { kind: "none" };
      const current = computeResolvedDecisions();
      const next: KdocDiffMergeDecisions = {
        ...current,
        [anchorId]: choice,
      };
      if (opts.decisions === undefined) {
        internalDecisions = next;
      }
      opts.onDecisionChange?.(next, { anchorId, choice });
      if (opts.decisions !== undefined) {
        // Controlled mode: wait for host to pass updated `decisions`, unless unchanged.
        return { kind: "none" };
      }
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "merge", anchorId };
      notify(change);
      return change;
    },

    setAllMergeDecisions(choice) {
      if (destroyed) return { kind: "none" };
      const changedIds = diffResult.changedBlockIds;
      if (changedIds.length === 0) return { kind: "none" };
      const nextMap: Record<string, KdocDiffMergeChoice> = {
        ...computeResolvedDecisions(),
      };
      for (const id of changedIds) {
        nextMap[id] = choice;
      }
      const next: KdocDiffMergeDecisions = nextMap;
      if (opts.decisions === undefined) {
        internalDecisions = next;
      }
      opts.onDecisionChange?.(next, { anchorId: "*", choice });
      if (opts.decisions !== undefined) {
        return { kind: "none" };
      }
      snapshot = buildSnapshot();
      const change: DiffViewerChange = { kind: "merge" };
      notify(change);
      return change;
    },

    setContainerWidth(width) {
      if (destroyed || width <= 0 || width === containerWidth) {
        return { kind: "none" };
      }
      const prevSnap = snapshot;
      containerWidth = width;
      const nextSnap = buildSnapshot();
      snapshot = nextSnap;

      const layoutThresholdChanged =
        prevSnap.isNarrowViewport !== nextSnap.isNarrowViewport ||
        prevSnap.showCompactSplitHint !== nextSnap.showCompactSplitHint ||
        prevSnap.isWideTocDock !== nextSnap.isWideTocDock;

      if (!layoutThresholdChanged) {
        // Width changed smoothly without crossing responsive breakpoints; no DOM change needed.
        return { kind: "none" };
      }
      const change: DiffViewerChange = { kind: "full" };
      notify(change);
      return change;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      abortAssets();
      listeners.clear();
    },
  };
}
