import type { KdocBlockDiff } from "./diff.ts";
import {
  renderBlockDiffHtml,
  renderSplitSideBlockHtml,
  renderTrackingStateDependencies,
  type KdocDiffRenderOptions,
  type KdocDiffRenderStateDependency,
} from "./diffRender.ts";

export interface KdocDiffSplitBlockHtml {
  readonly left: string | null;
  readonly right: string | null;
}

interface DependencySnapshotItem {
  readonly dependency: KdocDiffRenderStateDependency;
  readonly value: boolean | number;
}

interface CachedUnifiedEntry {
  readonly options: KdocDiffRenderOptions;
  readonly dependencyValues: readonly DependencySnapshotItem[];
  readonly html: string;
}

interface CachedSplitEntry {
  readonly options: KdocDiffRenderOptions;
  readonly dependencyValues: readonly DependencySnapshotItem[];
  readonly html: KdocDiffSplitBlockHtml;
}

export interface RenderedWithChange<T> {
  readonly value: T;
  readonly changed: boolean;
}

function setHas(set: ReadonlySet<string> | undefined, id: string): boolean {
  return set?.has(id) ?? false;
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

/** The expansion state value a dependency resolves to under `options`. */
export function resolveRenderDependencyState(
  options: KdocDiffRenderOptions,
  dependency: KdocDiffRenderStateDependency,
): boolean | number {
  switch (dependency.kind) {
    case "tableRows":
      return setHas(options.expandedTableRowGroups, dependency.id);
    case "codeLines":
      return setHas(options.expandedCodeLineGroups, dependency.id);
    case "tabs":
      return setHas(options.expandedAllTabs, dependency.anchorId)
        ? -1
        : (lookupSelectedTab(options, dependency.anchorId) ?? -2);
    case "snippets":
      return setHas(options.expandedSnippets, dependency.anchorId);
  }
}

function globalRenderOptionsEqual(
  a: KdocDiffRenderOptions,
  b: KdocDiffRenderOptions,
): boolean {
  return (
    a.resourceAdapter === b.resourceAdapter &&
    a.imageSourceMode === b.imageSourceMode &&
    a.locale === b.locale &&
    a.nested === b.nested &&
    a.includeMetaBar === b.includeMetaBar &&
    a.resolvedAssets === b.resolvedAssets
  );
}

/** True when a render-options change cannot affect any of `dependencies`. */
export function blockRenderOptionsEqual(
  a: KdocDiffRenderOptions,
  b: KdocDiffRenderOptions,
  dependencies: readonly KdocDiffRenderStateDependency[],
): boolean {
  if (a === b) return true;
  if (!globalRenderOptionsEqual(a, b)) return false;
  for (const dependency of dependencies) {
    if (
      resolveRenderDependencyState(a, dependency) !==
      resolveRenderDependencyState(b, dependency)
    ) {
      return false;
    }
  }
  return true;
}

function entryMatchesOptions(
  cachedOptions: KdocDiffRenderOptions,
  dependencyValues: readonly DependencySnapshotItem[],
  nextOptions: KdocDiffRenderOptions,
): boolean {
  if (cachedOptions === nextOptions) return true;
  if (!globalRenderOptionsEqual(cachedOptions, nextOptions)) return false;
  for (const item of dependencyValues) {
    if (
      resolveRenderDependencyState(nextOptions, item.dependency) !== item.value
    ) {
      return false;
    }
  }
  return true;
}

function snapshotDependencies(
  dependencies: readonly KdocDiffRenderStateDependency[],
  options: KdocDiffRenderOptions,
): readonly DependencySnapshotItem[] {
  return dependencies.map((dependency) => ({
    dependency,
    value: resolveRenderDependencyState(options, dependency),
  }));
}

/**
 * Per-block HTML & dependency-tracking cache shared by React and Vanilla diff
 * adapters. Keeping separate WeakMaps for `"unified"` and `"split"` preserves
 * both caches across view-mode toggles without leaking memory across document
 * updates, and captures nested container dependencies on every re-render.
 */
export class KdocDiffBlockRenderCache {
  private readonly unifiedCache = new WeakMap<
    KdocBlockDiff,
    CachedUnifiedEntry
  >();
  private readonly splitCache = new WeakMap<KdocBlockDiff, CachedSplitEntry>();

  renderUnified(block: KdocBlockDiff, options: KdocDiffRenderOptions): string {
    return this.renderUnifiedWithChange(block, options).value;
  }

  renderUnifiedWithChange(
    block: KdocBlockDiff,
    options: KdocDiffRenderOptions,
  ): RenderedWithChange<string> {
    const existing = this.unifiedCache.get(block);
    if (
      existing &&
      entryMatchesOptions(existing.options, existing.dependencyValues, options)
    ) {
      return { value: existing.html, changed: false };
    }
    const tracked = renderTrackingStateDependencies(() =>
      renderBlockDiffHtml(block, "unified", options),
    );
    this.unifiedCache.set(block, {
      options,
      dependencyValues: snapshotDependencies(tracked.dependencies, options),
      html: tracked.result,
    });
    return {
      value: tracked.result,
      changed: existing ? existing.html !== tracked.result : true,
    };
  }

  renderSplit(
    block: KdocBlockDiff,
    options: KdocDiffRenderOptions,
  ): KdocDiffSplitBlockHtml {
    return this.renderSplitWithChange(block, options).value;
  }

  renderSplitWithChange(
    block: KdocBlockDiff,
    options: KdocDiffRenderOptions,
  ): RenderedWithChange<KdocDiffSplitBlockHtml> {
    const existing = this.splitCache.get(block);
    if (
      existing &&
      entryMatchesOptions(existing.options, existing.dependencyValues, options)
    ) {
      return { value: existing.html, changed: false };
    }
    const tracked = renderTrackingStateDependencies(() => ({
      left: renderSplitSideBlockHtml(block, "left", options),
      right: renderSplitSideBlockHtml(block, "right", options),
    }));
    this.splitCache.set(block, {
      options,
      dependencyValues: snapshotDependencies(tracked.dependencies, options),
      html: tracked.result,
    });
    const changed = existing
      ? existing.html.left !== tracked.result.left ||
        existing.html.right !== tracked.result.right
      : true;
    return {
      value: tracked.result,
      changed,
    };
  }

  getTrackedDependencies(
    block: KdocBlockDiff,
    mode: "unified" | "split",
  ): readonly KdocDiffRenderStateDependency[] | undefined {
    const entry =
      mode === "unified"
        ? this.unifiedCache.get(block)
        : this.splitCache.get(block);
    return entry?.dependencyValues.map((item) => item.dependency);
  }

  isBlockDirty(
    block: KdocBlockDiff,
    mode: "unified" | "split",
    nextOptions: KdocDiffRenderOptions,
  ): boolean {
    const entry =
      mode === "unified"
        ? this.unifiedCache.get(block)
        : this.splitCache.get(block);
    if (!entry) return true;
    return !entryMatchesOptions(
      entry.options,
      entry.dependencyValues,
      nextOptions,
    );
  }

  isBlockOptionsPairEqual(
    block: KdocBlockDiff,
    mode: "unified" | "split",
    prevOptions: KdocDiffRenderOptions,
    nextOptions: KdocDiffRenderOptions,
  ): boolean {
    const dependencies = this.getTrackedDependencies(block, mode);
    if (!dependencies) {
      return prevOptions === nextOptions;
    }
    return blockRenderOptionsEqual(prevOptions, nextOptions, dependencies);
  }

  getDirtyAnchorIds(
    blocks: readonly KdocBlockDiff[],
    mode: "unified" | "split",
    nextOptions: KdocDiffRenderOptions,
  ): string[] {
    const dirty: string[] = [];
    for (const block of blocks) {
      if (this.isBlockDirty(block, mode, nextOptions)) {
        dirty.push(block.anchorId);
      }
    }
    return dirty;
  }
}
