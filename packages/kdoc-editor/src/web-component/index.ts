// Shadow DOM 隔离的 <kdoc-editor> Web Component（@docfabric/kdoc-editor/web-component）。
// 所有样式通过内置样式表注入 ShadowRoot，弹层/取色器/Dialog 自动挂载在 ShadowRoot 内部，
// 通过 composed: true 自定义事件（kdoc-ready / kdoc-change / kdoc-import-warnings）与宿主通信。
import { ensureKdocKatexFonts } from "@docfabric/kdoc-renderer";
import type {
  KdocHtmlImportWarning,
  KdocImageSourceMode,
  KdocImageSrcPolicy,
  KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import type {
  BlockChromeAdapter,
  BlockCreatedEvent,
  BlockPermissionConfig,
  BlockPermissionDeniedEvent,
  KdocHostShortcutHandler,
  KdocStructureConstraint,
  ReplaceDocumentOptions,
  ScrollToBlockOptions,
  SectionLifecycleEvent,
} from "../core/index.ts";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import type { JSONContent } from "@tiptap/core";
import type { AttachmentDisplayRef } from "../core/attachmentDisplay.ts";
import type { ImageDisplayRef } from "../core/imageDisplay.ts";
import type { KdocPreviewHostRef } from "../core/kdocPreview.ts";
import type {
  KdocEditorInput,
  KdocEditorTheme,
  KdocEditorValue,
  KdocEditorValueFormat,
} from "../core/valueCodec.ts";
import type { KdocEditorAiAssistant } from "../core/aiAuthoring.ts";
import {
  mountKdocEditor,
  type AttachmentActions,
  type EditorBlockRestriction,
  type ImageAssetSizeHint,
  type KdocEditorChrome,
  type KdocEditorInstance,
  type KdocEditorMode,
  type KdocEditorPreset,
  type KdocEditorVanillaOptions,
  type KdocEditorVariant,
  type KdocInsertKind,
} from "../vanilla/index.ts";
import { KDOC_EDITOR_SHADOW_CSS } from "./shadowCss.ts";

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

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

function parseValueAttr(
  raw: string | null,
  format?: KdocEditorValueFormat,
): KdocEditorInput | undefined {
  if (raw === null) return undefined;
  if (format === "html") return raw;
  const trimmed = raw.trim();
  if (
    (format === "kdoc" || format === "tiptap" || !format) &&
    trimmed.startsWith("{")
  ) {
    try {
      return JSON.parse(trimmed) as KdocEditorInput;
    } catch {
      return raw;
    }
  }
  return raw;
}

export class KdocEditorElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return [
      "value",
      "value-format",
      "input-format",
      "variant",
      "preset",
      "readonly",
      "theme",
      "isolate-theme",
      "locale",
      "aria-label",
      "empty-hint",
      "image-source-mode",
      "allow-loopback-http",
      "allowed-image-schemes",
      "sticky-header",
      "include-embedded-headings",
    ];
  }

  private _shadow: ShadowRoot | null = null;
  private _mountTarget: HTMLDivElement | null = null;
  private _instance: KdocEditorInstance | null = null;
  private _suppressAttrValueSync = false;

  private _value: KdocEditorInput | undefined;
  private _valueFormat: KdocEditorValueFormat | undefined;
  private _inputFormat: KdocEditorValueFormat | undefined;
  private _variant: KdocEditorVariant = "block";
  private _preset: KdocEditorPreset = "classic-standard";
  private _readOnly = false;
  private _mode: KdocEditorMode = "edit";
  private _theme: KdocEditorTheme = "light";
  private _isolateTheme = false;
  private _locale = "zh-CN";
  private _ariaLabel: string | undefined;
  private _emptyHint: string | undefined;
  private _stickyHeader = true;
  private _toolbarWidth: number | undefined;
  private _imageSourceMode: KdocImageSourceMode | undefined;
  private _allowLoopbackHttp: boolean | undefined;
  private _allowedImageSchemes: readonly string[] | undefined;
  private _ignoredShortcuts: readonly string[] | undefined;
  private _onHostShortcut: KdocHostShortcutHandler | undefined;
  private _resourceAdapter: KdocResourceAdapter | undefined;
  private _restriction: EditorBlockRestriction | undefined;
  private _chrome: KdocEditorChrome | undefined;
  private _aiAssistant: KdocEditorAiAssistant | undefined;
  private _imageDisplay: ImageDisplayRef | undefined;
  private _attachmentDisplay: AttachmentDisplayRef | undefined;
  private _attachmentActions: { current: AttachmentActions | null } | undefined;
  private _previewHost: KdocPreviewHostRef | undefined;
  private _insertKinds: readonly KdocInsertKind[] | undefined;
  private _uploadImage: KdocEditorVanillaOptions["uploadImage"];
  private _importExternalImage: KdocEditorVanillaOptions["importExternalImage"];
  private _onRequestAsset: KdocEditorVanillaOptions["onRequestAsset"];
  private _blockPermissions: BlockPermissionConfig | undefined;
  private _structureConstraint: KdocStructureConstraint | undefined;
  private _blockChrome: BlockChromeAdapter | undefined;
  private _includeEmbeddedHeadings: boolean | undefined;
  private _onPermissionDenied:
    ((event: BlockPermissionDeniedEvent) => void) | undefined;
  private _onBlockCreated: ((events: BlockCreatedEvent[]) => void) | undefined;
  private _onSectionInserted:
    ((event: SectionLifecycleEvent) => void) | undefined;
  private _onSectionUpdated:
    ((event: SectionLifecycleEvent) => void) | undefined;
  private _onSectionDeleted:
    ((event: SectionLifecycleEvent) => void) | undefined;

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
    if (this._instance) {
      this._instance.destroy();
      this._instance = null;
    }
  }

  attributeChangedCallback(
    name: string,
    _oldValue: string | null,
    newValue: string | null,
  ): void {
    switch (name) {
      case "value": {
        if (this._suppressAttrValueSync) return;
        const parsed = parseValueAttr(
          newValue,
          this._valueFormat ?? this._inputFormat,
        );
        this._value = parsed;
        if (this._instance && parsed !== undefined) {
          this._instance.setValue(
            parsed,
            this._valueFormat ?? this._inputFormat,
          );
        }
        return;
      }
      case "value-format":
        this._valueFormat =
          newValue === "kdoc" || newValue === "tiptap" || newValue === "html"
            ? newValue
            : undefined;
        break;
      case "input-format":
        this._inputFormat =
          newValue === "kdoc" || newValue === "tiptap" || newValue === "html"
            ? newValue
            : undefined;
        break;
      case "variant":
        this._variant = newValue === "classic" ? "classic" : "block";
        break;
      case "preset":
        this._preset =
          newValue === "classic-full" ? "classic-full" : "classic-standard";
        break;
      case "readonly":
        this._readOnly = parseBooleanAttr(this, "readonly", false);
        break;
      case "theme":
        this._theme =
          newValue === "dark" || newValue === "auto" ? newValue : "light";
        break;
      case "isolate-theme":
        this._isolateTheme = parseBooleanAttr(this, "isolate-theme", false);
        break;
      case "locale":
        this._locale = newValue ?? "zh-CN";
        break;
      case "aria-label":
        this._ariaLabel = newValue ?? undefined;
        break;
      case "empty-hint":
        this._emptyHint = newValue ?? undefined;
        break;
      case "image-source-mode":
        this._imageSourceMode =
          newValue === "asset-only" || newValue === "external-allowed"
            ? newValue
            : undefined;
        break;
      case "sticky-header":
        this._stickyHeader = parseBooleanAttr(this, "sticky-header", true);
        break;
      case "include-embedded-headings":
        this._includeEmbeddedHeadings = parseBooleanAttr(
          this,
          "include-embedded-headings",
          true,
        );
        break;
    }
    this.syncMount();
  }

  get value(): KdocEditorInput | undefined {
    if (this._instance) {
      return this._instance.getJSON() ?? this._value;
    }
    return this._value;
  }
  set value(val: KdocEditorInput | undefined) {
    this._value = val;
    if (this._instance && val !== undefined) {
      this._instance.setValue(val, this._valueFormat ?? this._inputFormat);
    }
  }

  get valueFormat(): KdocEditorValueFormat | undefined {
    return this._valueFormat ?? this._inputFormat;
  }
  set valueFormat(val: KdocEditorValueFormat | undefined) {
    this._valueFormat = val;
    this.syncMount();
  }

  get inputFormat(): KdocEditorValueFormat | undefined {
    return this._inputFormat ?? this._valueFormat;
  }
  set inputFormat(val: KdocEditorValueFormat | undefined) {
    this._inputFormat = val;
    this.syncMount();
  }

  get variant(): KdocEditorVariant {
    return this._variant;
  }
  set variant(val: KdocEditorVariant) {
    this._variant = val;
    this.syncMount();
  }

  get preset(): KdocEditorPreset {
    return this._preset;
  }
  set preset(val: KdocEditorPreset) {
    this._preset = val;
    this.syncMount();
  }

  get readOnly(): boolean {
    return this._readOnly;
  }
  set readOnly(val: boolean) {
    this._readOnly = Boolean(val);
    this.syncMount();
  }

  get mode(): KdocEditorMode {
    return this._mode;
  }
  set mode(val: KdocEditorMode) {
    this._mode = val;
    this.syncMount();
  }

  get theme(): KdocEditorTheme {
    return this._theme;
  }
  set theme(val: KdocEditorTheme) {
    this._theme = val;
    this.syncMount();
  }

  get isolateTheme(): boolean {
    return this._isolateTheme;
  }
  set isolateTheme(val: boolean) {
    this._isolateTheme = Boolean(val);
    this.syncMount();
  }

  get locale(): string {
    return this._locale;
  }
  set locale(val: string) {
    this._locale = val;
    this.syncMount();
  }

  get imageSourceMode(): KdocImageSourceMode | undefined {
    return this._imageSourceMode;
  }
  set imageSourceMode(val: KdocImageSourceMode | undefined) {
    this._imageSourceMode = val;
    this.syncMount();
  }

  get resourceAdapter(): KdocResourceAdapter | undefined {
    return this._resourceAdapter;
  }
  set resourceAdapter(val: KdocResourceAdapter | undefined) {
    this._resourceAdapter = val;
    this.syncMount();
  }

  get allowLoopbackHttp(): boolean | undefined {
    if (this._allowLoopbackHttp !== undefined) return this._allowLoopbackHttp;
    if (!this.hasAttribute("allow-loopback-http")) return undefined;
    const raw = this.getAttribute("allow-loopback-http");
    if (
      raw === null ||
      raw === "" ||
      raw === "true" ||
      raw === "allow-loopback-http"
    ) {
      return true;
    }
    if (raw === "false") return false;
    return undefined;
  }
  set allowLoopbackHttp(val: boolean | undefined) {
    this._allowLoopbackHttp = val;
    this.syncMount();
  }

  get allowedImageSchemes(): readonly string[] | undefined {
    if (this._allowedImageSchemes !== undefined) {
      return this._allowedImageSchemes;
    }
    if (!this.hasAttribute("allowed-image-schemes")) return undefined;
    return (this.getAttribute("allowed-image-schemes") ?? "")
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  set allowedImageSchemes(val: readonly string[] | undefined) {
    this._allowedImageSchemes = val;
    this.syncMount();
  }

  get ignoredShortcuts(): readonly string[] | undefined {
    return this._ignoredShortcuts;
  }
  set ignoredShortcuts(val: readonly string[] | undefined) {
    this._ignoredShortcuts = val;
    this.syncMount();
  }

  get onHostShortcut(): KdocHostShortcutHandler | undefined {
    return this._onHostShortcut;
  }
  set onHostShortcut(val: KdocHostShortcutHandler | undefined) {
    this._onHostShortcut = val;
    this.syncMount();
  }

  get restriction(): EditorBlockRestriction | undefined {
    return this._restriction;
  }
  set restriction(val: EditorBlockRestriction | undefined) {
    this._restriction = val;
    this.syncMount();
  }

  get chrome(): KdocEditorChrome | undefined {
    return this._chrome;
  }
  set chrome(val: KdocEditorChrome | undefined) {
    this._chrome = val;
    this.syncMount();
  }

  get aiAssistant(): KdocEditorAiAssistant | undefined {
    return this._aiAssistant;
  }
  set aiAssistant(val: KdocEditorAiAssistant | undefined) {
    this._aiAssistant = val;
    this.syncMount();
  }

  get imageDisplay(): ImageDisplayRef | undefined {
    return this._imageDisplay;
  }
  set imageDisplay(val: ImageDisplayRef | undefined) {
    this._imageDisplay = val;
    this.syncMount();
  }

  get attachmentDisplay(): AttachmentDisplayRef | undefined {
    return this._attachmentDisplay;
  }
  set attachmentDisplay(val: AttachmentDisplayRef | undefined) {
    this._attachmentDisplay = val;
    this.syncMount();
  }

  get attachmentActions(): { current: AttachmentActions | null } | undefined {
    return this._attachmentActions;
  }
  set attachmentActions(
    val: { current: AttachmentActions | null } | undefined,
  ) {
    this._attachmentActions = val;
    this.syncMount();
  }

  get previewHost(): KdocPreviewHostRef | undefined {
    return this._previewHost;
  }
  set previewHost(val: KdocPreviewHostRef | undefined) {
    this._previewHost = val;
    this.syncMount();
  }

  get insertKinds(): readonly KdocInsertKind[] | undefined {
    return this._insertKinds;
  }
  set insertKinds(val: readonly KdocInsertKind[] | undefined) {
    this._insertKinds = val;
    this.syncMount();
  }

  get uploadImage(): KdocEditorVanillaOptions["uploadImage"] {
    return this._uploadImage;
  }
  set uploadImage(val: KdocEditorVanillaOptions["uploadImage"]) {
    this._uploadImage = val;
    this.syncMount();
  }

  get importExternalImage(): KdocEditorVanillaOptions["importExternalImage"] {
    return this._importExternalImage;
  }
  set importExternalImage(
    val: KdocEditorVanillaOptions["importExternalImage"],
  ) {
    this._importExternalImage = val;
    this.syncMount();
  }

  get onRequestAsset(): KdocEditorVanillaOptions["onRequestAsset"] {
    return this._onRequestAsset;
  }
  set onRequestAsset(val: KdocEditorVanillaOptions["onRequestAsset"]) {
    this._onRequestAsset = val;
    this.syncMount();
  }

  get blockPermissions(): BlockPermissionConfig | undefined {
    return this._blockPermissions;
  }
  set blockPermissions(val: BlockPermissionConfig | undefined) {
    this._blockPermissions = val;
    if (this._instance) {
      this._instance.setBlockPermissions(val ?? {}, this._structureConstraint);
    } else {
      this.syncMount();
    }
  }

  get structureConstraint(): KdocStructureConstraint | undefined {
    return this._structureConstraint;
  }
  set structureConstraint(val: KdocStructureConstraint | undefined) {
    this._structureConstraint = val;
    this.syncMount();
  }

  get blockChrome(): BlockChromeAdapter | undefined {
    return this._blockChrome;
  }
  set blockChrome(val: BlockChromeAdapter | undefined) {
    this._blockChrome = val;
    this.syncMount();
  }

  get includeEmbeddedHeadings(): boolean {
    if (this._includeEmbeddedHeadings !== undefined) {
      return this._includeEmbeddedHeadings;
    }
    return parseBooleanAttr(this, "include-embedded-headings", true);
  }
  set includeEmbeddedHeadings(val: boolean | undefined) {
    this._includeEmbeddedHeadings = val;
    this.syncMount();
  }

  get onPermissionDenied():
    ((event: BlockPermissionDeniedEvent) => void) | undefined {
    return this._onPermissionDenied;
  }
  set onPermissionDenied(
    val: ((event: BlockPermissionDeniedEvent) => void) | undefined,
  ) {
    this._onPermissionDenied = val;
    this.syncMount();
  }

  get onBlockCreated(): ((events: BlockCreatedEvent[]) => void) | undefined {
    return this._onBlockCreated;
  }
  set onBlockCreated(val: ((events: BlockCreatedEvent[]) => void) | undefined) {
    this._onBlockCreated = val;
    this.syncMount();
  }

  get onSectionInserted():
    ((event: SectionLifecycleEvent) => void) | undefined {
    return this._onSectionInserted;
  }
  set onSectionInserted(
    val: ((event: SectionLifecycleEvent) => void) | undefined,
  ) {
    this._onSectionInserted = val;
    this.syncMount();
  }

  get onSectionUpdated(): ((event: SectionLifecycleEvent) => void) | undefined {
    return this._onSectionUpdated;
  }
  set onSectionUpdated(
    val: ((event: SectionLifecycleEvent) => void) | undefined,
  ) {
    this._onSectionUpdated = val;
    this.syncMount();
  }

  get onSectionDeleted(): ((event: SectionLifecycleEvent) => void) | undefined {
    return this._onSectionDeleted;
  }
  set onSectionDeleted(
    val: ((event: SectionLifecycleEvent) => void) | undefined,
  ) {
    this._onSectionDeleted = val;
    this.syncMount();
  }

  getJSON(): JSONContent | null {
    return this._instance?.getJSON() ?? null;
  }

  getKdoc(): KDocDocument {
    if (!this._instance) {
      throw new Error("<kdoc-editor> is not mounted yet");
    }
    return this._instance.getKdoc();
  }

  getHtml(): string {
    return this._instance?.getHtml() ?? "";
  }

  async getHtmlAsync(): Promise<string> {
    if (!this._instance) return "";
    return await this._instance.getHtmlAsync();
  }

  getValue(): KdocEditorValue {
    if (!this._instance) {
      throw new Error("<kdoc-editor> is not mounted yet");
    }
    return this._instance.getValue();
  }

  setValue(input: KdocEditorInput, format?: KdocEditorValueFormat): boolean {
    this._value = input;
    return this._instance?.setValue(input, format) ?? false;
  }

  setHtml(html: string): boolean {
    this._value = html;
    return this._instance?.setHtml(html) ?? false;
  }

  insertImage(
    assetId: string,
    altText?: string,
    assetVersion?: number,
    sizeHint?: ImageAssetSizeHint,
  ): void {
    this._instance?.insertImage(assetId, altText, assetVersion, sizeHint);
  }

  insertExternalImage(
    src: string,
    altText?: string,
    sizeHint?: ImageAssetSizeHint,
  ): void {
    this._instance?.insertExternalImage(src, altText, sizeHint);
  }

  replaceDocument(
    next: KDocDocument | unknown,
    options?: ReplaceDocumentOptions,
  ): boolean {
    return this._instance?.replaceDocument(next, options) ?? false;
  }

  scrollToBlock(blockId: string, options?: ScrollToBlockOptions): boolean {
    return this._instance?.scrollToBlock(blockId, options) ?? false;
  }

  override focus(): void {
    this._instance?.focus();
  }

  undo(): void {
    this._instance?.undo();
  }

  redo(): void {
    this._instance?.redo();
  }

  canUndo(): boolean {
    return this._instance?.canUndo() ?? false;
  }

  canRedo(): boolean {
    return this._instance?.canRedo() ?? false;
  }

  clearHistory(): boolean {
    return this._instance?.clearHistory() ?? false;
  }

  setBlockPermissions(
    config: BlockPermissionConfig,
    structureConstraint?: KdocStructureConstraint,
  ): void {
    this._blockPermissions = config;
    if (structureConstraint !== undefined) {
      this._structureConstraint = structureConstraint;
    }
    this._instance?.setBlockPermissions(config, structureConstraint);
  }

  private emitEvent<T>(name: string, detail: T): void {
    if (
      typeof CustomEvent === "undefined" ||
      typeof this.dispatchEvent !== "function"
    ) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private buildOptions(): KdocEditorVanillaOptions {
    const attrValue =
      this._value !== undefined
        ? this._value
        : parseValueAttr(
            this.getAttribute("value"),
            this._valueFormat ?? this._inputFormat,
          );
    return {
      value: attrValue,
      valueFormat: this._valueFormat ?? this._inputFormat,
      variant: this._variant,
      preset: this._preset,
      readOnly: this._readOnly,
      mode: this._mode,
      theme: this._theme,
      ...(this._isolateTheme ? { isolateTheme: true } : {}),
      locale: this._locale,
      stickyHeader: this._stickyHeader,
      ...(this._ariaLabel !== undefined ? { ariaLabel: this._ariaLabel } : {}),
      ...(this._emptyHint !== undefined ? { emptyHint: this._emptyHint } : {}),
      ...(this._toolbarWidth !== undefined
        ? { toolbarWidth: this._toolbarWidth }
        : {}),
      ...(this._imageSourceMode !== undefined
        ? { imageSourceMode: this._imageSourceMode }
        : {}),
      ...(this._resourceAdapter !== undefined
        ? { resourceAdapter: this._resourceAdapter }
        : {}),
      ...(this.allowLoopbackHttp !== undefined
        ? { allowLoopbackHttp: this.allowLoopbackHttp }
        : {}),
      ...(this.allowedImageSchemes !== undefined
        ? { allowedImageSchemes: this.allowedImageSchemes }
        : {}),
      ...(this._ignoredShortcuts !== undefined
        ? { ignoredShortcuts: this._ignoredShortcuts }
        : {}),
      ...(this._onHostShortcut !== undefined
        ? { onHostShortcut: this._onHostShortcut }
        : {}),
      ...(this._restriction !== undefined
        ? { restriction: this._restriction }
        : {}),
      ...(this._chrome !== undefined ? { chrome: this._chrome } : {}),
      ...(this._aiAssistant !== undefined
        ? { aiAssistant: this._aiAssistant }
        : {}),
      ...(this._imageDisplay !== undefined
        ? { imageDisplay: this._imageDisplay }
        : {}),
      ...(this._attachmentDisplay !== undefined
        ? { attachmentDisplay: this._attachmentDisplay }
        : {}),
      ...(this._attachmentActions !== undefined
        ? { attachmentActions: this._attachmentActions }
        : {}),
      ...(this._previewHost !== undefined
        ? { previewHost: this._previewHost }
        : {}),
      ...(this._insertKinds !== undefined
        ? { insertKinds: this._insertKinds }
        : {}),
      ...(this._uploadImage !== undefined
        ? { uploadImage: this._uploadImage }
        : {}),
      ...(this._importExternalImage !== undefined
        ? { importExternalImage: this._importExternalImage }
        : {}),
      ...(this._onRequestAsset !== undefined
        ? { onRequestAsset: this._onRequestAsset }
        : {}),
      ...(this._blockPermissions !== undefined
        ? { blockPermissions: this._blockPermissions }
        : {}),
      ...(this._structureConstraint !== undefined
        ? { structureConstraint: this._structureConstraint }
        : {}),
      ...(this._blockChrome !== undefined
        ? { blockChrome: this._blockChrome }
        : {}),
      ...(this._includeEmbeddedHeadings !== undefined
        ? { includeEmbeddedHeadings: this._includeEmbeddedHeadings }
        : {}),
      onPermissionDenied: (event: BlockPermissionDeniedEvent) => {
        this._onPermissionDenied?.(event);
        this.emitEvent("kdoc-permission-denied", event);
      },
      onBlockCreated: (events: BlockCreatedEvent[]) => {
        this._onBlockCreated?.(events);
        this.emitEvent("kdoc-blocks-created", { events });
      },
      onSectionInserted: (event: SectionLifecycleEvent) => {
        this._onSectionInserted?.(event);
        this.emitEvent("kdoc-section-inserted", event);
      },
      onSectionUpdated: (event: SectionLifecycleEvent) => {
        this._onSectionUpdated?.(event);
        this.emitEvent("kdoc-section-updated", event);
      },
      onSectionDeleted: (event: SectionLifecycleEvent) => {
        this._onSectionDeleted?.(event);
        this.emitEvent("kdoc-section-deleted", event);
      },
      onReady: () => {
        this.emitEvent("kdoc-ready", { ready: true });
      },
      onValueChange: (val: KdocEditorValue) => {
        this.emitEvent("kdoc-change", val);
      },
      onImportWarnings: (warnings: readonly KdocHtmlImportWarning[]) => {
        this.emitEvent("kdoc-import-warnings", { warnings });
      },
    };
  }

  private ensureShadowMounted(): void {
    if (!this._shadow) return;
    if (!this._mountTarget) {
      const doc = this.ownerDocument;
      const styleEl = doc.createElement("style");
      styleEl.setAttribute("data-kdoc-editor-shadow-style", "");
      styleEl.textContent = KDOC_EDITOR_SHADOW_CSS;

      const mountTarget = doc.createElement("div");
      mountTarget.className = "kdoc-editor-shadow-root";

      this._shadow.innerHTML = "";
      this._shadow.append(styleEl, mountTarget);
      this._mountTarget = mountTarget;
    }
    if (!this._instance) {
      this._instance = mountKdocEditor(this._mountTarget, this.buildOptions());
    }
  }

  private syncMount(): void {
    if (!this._instance) return;
    const opts = this.buildOptions();
    const { value: _omitValue, ...nonValuePatch } = opts;
    this._instance.update(nonValuePatch);
  }
}

export function defineKdocEditorElement(tagName = "kdoc-editor"): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, KdocEditorElement);
  }
}

defineKdocEditorElement();

export { KDOC_EDITOR_SHADOW_CSS };
export type {
  KdocEditorInstance,
  KdocEditorVanillaOptions,
} from "../vanilla/index.ts";
export type {
  BlockChromeAdapter,
  BlockCreatedEvent,
  BlockPermissionConfig,
  BlockPermissionDeniedEvent,
  KdocHostShortcutHandler,
  KdocImageSrcPolicy,
  KdocStructureConstraint,
  ReplaceDocumentOptions,
  ScrollToBlockOptions,
};
