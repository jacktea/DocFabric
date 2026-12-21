// Shadow DOM 隔离的 <kdoc-diff> Web Component（@docfabric/kdoc-diff/web-component）。
// 零 React、零外部 CSS 污染：全部对比交互、全屏、折叠、大纲与自定义事件在 Shadow Root 内闭合。
import { ensureKdocKatexFonts } from "@docfabric/kdoc-renderer";
import type {
  KdocHtmlImportWarning,
  KdocImageSourceMode,
  KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import type { KdocDocumentDiffResult } from "../core/diff.ts";
import type {
  KdocDiffAssetRefs,
  KdocDiffResolvedAssets,
} from "../core/diffRender.ts";
import type { DiffPreviewHostInput } from "../core/resourceResolve.ts";
import type {
  KdocDiffInteractionMode,
  KdocDiffMergeChoice,
  KdocDiffMergeDecisions,
  KdocDiffSideInput,
  KdocDiffTheme,
} from "../core/types.ts";
import {
  mountKdocDiff,
  type KdocDiffHandle,
  type KdocDiffVanillaExtraView,
  type MountKdocDiffOptions,
} from "../vanilla/index.ts";
import { KDOC_DIFF_SHADOW_CSS } from "./shadowCss.ts";

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

function parseListAttr(
  el: HTMLElement,
  attr: string,
): readonly string[] | undefined {
  if (!el.hasAttribute(attr)) return undefined;
  const raw = el.getAttribute(attr) ?? "";
  return raw
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseBooleanAttr(
  el: HTMLElement,
  attr: string,
  defaultValue: boolean,
): boolean {
  if (!el.hasAttribute(attr)) return defaultValue;
  const raw = el.getAttribute(attr);
  if (raw === null || raw === "" || raw === "true" || raw === attr) return true;
  if (raw === "false") return false;
  return defaultValue;
}

export class KdocDiffElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return [
      "mode",
      "view-mode",
      "locale",
      "theme",
      "collapse-unchanged",
      "fullscreen-mode",
      "is-fullscreen",
      "enable-similarity-match",
      "empty-copy",
      "image-source-mode",
      "allow-loopback-http",
      "allowed-image-schemes",
    ];
  }

  private _shadow: ShadowRoot | null = null;
  private _mountTarget: HTMLDivElement | null = null;
  private _handle: KdocDiffHandle | null = null;

  private _left: KdocDiffSideInput = { label: "Left", blocks: [] };
  private _right: KdocDiffSideInput = { label: "Right", blocks: [] };
  private _resourceAdapter: KdocResourceAdapter | null | undefined = undefined;
  private _resolveAssets:
    ((refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>) | undefined =
    undefined;
  private _previewHost: DiffPreviewHostInput = undefined;
  private _highlightedBlockId: string | null | undefined = undefined;
  private _headerExtraViews: readonly KdocDiffVanillaExtraView[] | undefined =
    undefined;

  private _mode: KdocDiffInteractionMode | undefined = undefined;
  private _decisions: KdocDiffMergeDecisions | undefined = undefined;
  private _viewMode: string | undefined = undefined;
  private _locale: string | undefined = undefined;
  private _theme: KdocDiffTheme | undefined = undefined;
  private _collapseUnchanged: boolean | undefined = undefined;
  private _fullscreenMode: "internal" | "controlled" | undefined = undefined;
  private _isFullscreen: boolean | undefined = undefined;
  private _enableSimilarityMatch: boolean | undefined = undefined;
  private _emptyCopy: string | undefined = undefined;
  private _imageSourceMode: KdocImageSourceMode | undefined = undefined;
  private _allowLoopbackHttp: boolean | undefined = undefined;
  private _allowedImageSchemes: readonly string[] | undefined = undefined;

  constructor() {
    super();
    if (typeof this.attachShadow === "function") {
      this._shadow = this.attachShadow({ mode: "open" });
    }
  }

  connectedCallback(): void {
    ensureKdocKatexFonts(this.ownerDocument);
    this.ensureShadowMounted();
  }

  disconnectedCallback(): void {
    this._handle?.destroy();
    this._handle = null;
  }

  attributeChangedCallback(): void {
    if (this._handle) {
      this._handle.update(this.buildOptions());
    }
  }

  get left(): KdocDiffSideInput {
    return this._left;
  }
  set left(value: KdocDiffSideInput) {
    this._left = value;
    this.syncMount();
  }

  get right(): KdocDiffSideInput {
    return this._right;
  }
  set right(value: KdocDiffSideInput) {
    this._right = value;
    this.syncMount();
  }

  get resourceAdapter(): KdocResourceAdapter | null | undefined {
    return this._resourceAdapter;
  }
  set resourceAdapter(value: KdocResourceAdapter | null | undefined) {
    this._resourceAdapter = value;
    this.syncMount();
  }

  get resolveAssets():
    ((refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>) | undefined {
    return this._resolveAssets;
  }
  set resolveAssets(
    value:
      | ((refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>)
      | undefined,
  ) {
    this._resolveAssets = value;
    this.syncMount();
  }

  get previewHost(): DiffPreviewHostInput {
    return this._previewHost;
  }
  set previewHost(value: DiffPreviewHostInput) {
    this._previewHost = value;
    this.syncMount();
  }

  get highlightedBlockId(): string | null | undefined {
    return this._highlightedBlockId;
  }
  set highlightedBlockId(value: string | null | undefined) {
    this._highlightedBlockId = value;
    this.syncMount();
  }

  get headerExtraViews(): readonly KdocDiffVanillaExtraView[] | undefined {
    return this._headerExtraViews;
  }
  set headerExtraViews(value: readonly KdocDiffVanillaExtraView[] | undefined) {
    this._headerExtraViews = value;
    this.syncMount();
  }

  get viewMode(): string | undefined {
    return this._viewMode ?? (this.getAttribute("view-mode") || undefined);
  }
  set viewMode(value: string | undefined) {
    this._viewMode = value;
    this.syncMount();
  }

  get locale(): string | undefined {
    return this._locale ?? (this.getAttribute("locale") || undefined);
  }
  set locale(value: string | undefined) {
    this._locale = value;
    this.syncMount();
  }

  get theme(): KdocDiffTheme | undefined {
    const attr = this.getAttribute("theme");
    if (attr === "light" || attr === "dark" || attr === "auto") {
      return this._theme ?? attr;
    }
    return this._theme;
  }
  set theme(value: KdocDiffTheme | undefined) {
    this._theme = value;
    this.syncMount();
  }

  get collapseUnchanged(): boolean {
    return (
      this._collapseUnchanged ??
      parseBooleanAttr(this, "collapse-unchanged", true)
    );
  }
  set collapseUnchanged(value: boolean) {
    this._collapseUnchanged = value;
    this.syncMount();
  }

  get fullscreenMode(): "internal" | "controlled" {
    const attr = this.getAttribute("fullscreen-mode");
    return (
      this._fullscreenMode ??
      (attr === "controlled" ? "controlled" : "internal")
    );
  }
  set fullscreenMode(value: "internal" | "controlled") {
    this._fullscreenMode = value;
    this.syncMount();
  }

  get isFullscreen(): boolean | undefined {
    if (this._isFullscreen !== undefined) return this._isFullscreen;
    if (!this.hasAttribute("is-fullscreen")) return undefined;
    return parseBooleanAttr(this, "is-fullscreen", false);
  }
  set isFullscreen(value: boolean | undefined) {
    this._isFullscreen = value;
    this.syncMount();
  }

  get enableSimilarityMatch(): boolean {
    return (
      this._enableSimilarityMatch ??
      parseBooleanAttr(this, "enable-similarity-match", true)
    );
  }
  set enableSimilarityMatch(value: boolean) {
    this._enableSimilarityMatch = value;
    this.syncMount();
  }

  get emptyCopy(): string | undefined {
    return this._emptyCopy ?? (this.getAttribute("empty-copy") || undefined);
  }
  set emptyCopy(value: string | undefined) {
    this._emptyCopy = value;
    this.syncMount();
  }

  get mode(): KdocDiffInteractionMode {
    const attr = this.getAttribute("mode");
    return this._mode ?? (attr === "merge" ? "merge" : "review");
  }
  set mode(value: KdocDiffInteractionMode | undefined) {
    this._mode = value;
    this.syncMount();
  }

  get decisions(): KdocDiffMergeDecisions | undefined {
    return this._decisions;
  }
  set decisions(value: KdocDiffMergeDecisions | undefined) {
    this._decisions = value;
    this.syncMount();
  }

  get allowLoopbackHttp(): boolean | undefined {
    if (this._allowLoopbackHttp !== undefined) return this._allowLoopbackHttp;
    if (!this.hasAttribute("allow-loopback-http")) return undefined;
    return parseBooleanAttr(this, "allow-loopback-http", false);
  }
  set allowLoopbackHttp(value: boolean | undefined) {
    this._allowLoopbackHttp = value;
    this.syncMount();
  }

  get allowedImageSchemes(): readonly string[] | undefined {
    if (this._allowedImageSchemes !== undefined) {
      return this._allowedImageSchemes;
    }
    return parseListAttr(this, "allowed-image-schemes");
  }
  set allowedImageSchemes(value: readonly string[] | undefined) {
    this._allowedImageSchemes = value;
    this.syncMount();
  }

  get imageSourceMode(): KdocImageSourceMode | undefined {
    const attr = this.getAttribute("image-source-mode");
    if (attr === "asset-only" || attr === "external-allowed") {
      return this._imageSourceMode ?? attr;
    }
    return this._imageSourceMode;
  }
  set imageSourceMode(value: KdocImageSourceMode | undefined) {
    this._imageSourceMode = value;
    this.syncMount();
  }

  setViewMode(mode: string): void {
    this.ensureShadowMounted();
    this._handle?.setViewMode(mode);
  }

  setFullscreen(open: boolean): void {
    this.ensureShadowMounted();
    this._handle?.setFullscreen(open);
  }

  setDecision(anchorId: string, choice: KdocDiffMergeChoice): void {
    this.ensureShadowMounted();
    this._handle?.setDecision(anchorId, choice);
  }

  setAllDecisions(choice: KdocDiffMergeChoice): void {
    this.ensureShadowMounted();
    this._handle?.setAllDecisions(choice);
  }

  getMergeDecisions(): KdocDiffMergeDecisions {
    this.ensureShadowMounted();
    return this._handle?.getMergeDecisions() ?? {};
  }

  getStats(): KdocDocumentDiffResult["stats"] {
    this.ensureShadowMounted();
    return (
      this._handle?.getStats() ?? {
        total: 0,
        unchanged: 0,
        added: 0,
        removed: 0,
        modified: 0,
        moved: 0,
        similarityMatched: 0,
        collapsedBlocks: 0,
      }
    );
  }

  private emitEvent<T>(name: string, detail: T): void {
    if (typeof CustomEvent === "undefined") return;
    this.dispatchEvent(
      new CustomEvent(name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private buildOptions(): MountKdocDiffOptions {
    return {
      left: this._left,
      right: this._right,
      mode: this.mode,
      ...(this._decisions !== undefined ? { decisions: this._decisions } : {}),
      viewMode: this.viewMode,
      locale: this.locale,
      theme: this.theme,
      collapseUnchanged: this.collapseUnchanged,
      fullscreenMode: this.fullscreenMode,
      isFullscreen: this.isFullscreen,
      enableSimilarityMatch: this.enableSimilarityMatch,
      emptyCopy: this.emptyCopy,
      imageSourceMode: this.imageSourceMode,
      ...(this.allowLoopbackHttp !== undefined
        ? { allowLoopbackHttp: this.allowLoopbackHttp }
        : {}),
      ...(this.allowedImageSchemes !== undefined
        ? { allowedImageSchemes: this.allowedImageSchemes }
        : {}),
      resourceAdapter: this._resourceAdapter,
      resolveAssets: this._resolveAssets,
      previewHost: this._previewHost,
      highlightedBlockId: this._highlightedBlockId,
      headerExtraViews: this._headerExtraViews,
      onDecisionChange: (decisions, change) => {
        this.emitEvent("kdoc-diff-decision-change", {
          decisions,
          anchorId: change.anchorId,
          choice: change.choice,
        });
      },
      onViewModeChange: (mode) => {
        this.emitEvent("kdoc-diff-mode-change", { viewMode: mode });
      },
      onFullscreenChange: (fullscreen) => {
        this.emitEvent("kdoc-diff-fullscreen-change", {
          isFullscreen: fullscreen,
        });
      },
      onImportWarnings: (
        side: "left" | "right",
        warnings: readonly KdocHtmlImportWarning[],
      ) => {
        this.emitEvent("kdoc-diff-import-warnings", { side, warnings });
      },
    };
  }

  private ensureShadowMounted(): void {
    if (!this._shadow) return;
    if (!this._mountTarget) {
      const doc = this.ownerDocument;
      const styleEl = doc.createElement("style");
      styleEl.setAttribute("data-kdoc-diff-styles", "");
      styleEl.textContent = KDOC_DIFF_SHADOW_CSS;

      const mountTarget = doc.createElement("div");
      mountTarget.className = "kdoc-diff-wc-container";

      this._shadow.innerHTML = "";
      this._shadow.append(styleEl, mountTarget);
      this._mountTarget = mountTarget;
    }
    if (!this._handle) {
      this._handle = mountKdocDiff(this._mountTarget, this.buildOptions());
    }
  }

  private syncMount(): void {
    if (this._handle) {
      this._handle.update(this.buildOptions());
    }
  }
}

export function defineKdocDiffElement(tagName = "kdoc-diff"): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, KdocDiffElement);
  }
}

defineKdocDiffElement();
