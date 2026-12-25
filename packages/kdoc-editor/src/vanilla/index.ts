import * as React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { AttachmentDisplayRef } from "../core/attachmentDisplay.ts";
import type { ImageDisplayRef } from "../core/imageDisplay.ts";
import type { KdocPreviewHostRef } from "../core/kdocPreview.ts";
import type {
  KdocEditorInput,
  KdocEditorTheme,
  KdocEditorValue,
  KdocEditorValueFormat,
} from "../core/valueCodec.ts";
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
import {
  KdocEditor,
  type AttachmentActions,
  type EditorBlockRestriction,
  type ImageAssetSizeHint,
  type KdocEditorChrome,
  type KdocEditorHandle,
  type KdocEditorMode,
  type KdocEditorPreset,
  type KdocEditorProps,
  type KdocEditorVariant,
  type KdocInsertKind,
} from "../react/KdocEditor.tsx";

export interface KdocEditorVanillaOptions extends Omit<
  KdocEditorProps,
  "value"
> {
  /** 初始/受控文档输入（Tiptap JSON / KDoc V1 / HTML 字符串）。 */
  value?: KdocEditorInput;
  /** 只读快捷开关（等价于 editable: false）。 */
  readOnly?: boolean;
}

export interface KdocEditorInstance {
  getJSON(): JSONContent | null;
  getKdoc(): KDocDocument;
  getHtml(): string;
  getHtmlAsync(): Promise<string>;
  getValue(): KdocEditorValue;
  setValue(input: KdocEditorInput, format?: KdocEditorValueFormat): boolean;
  setHtml(html: string): boolean;
  setVariant(variant: KdocEditorVariant): void;
  setReadOnly(readOnly: boolean): void;
  insertImage(
    assetId: string,
    altText?: string,
    assetVersion?: number,
    sizeHint?: ImageAssetSizeHint,
  ): void;
  insertExternalImage(
    src: string,
    altText?: string,
    sizeHint?: ImageAssetSizeHint,
  ): void;
  replaceDocument(
    next: KDocDocument | unknown,
    options?: ReplaceDocumentOptions,
  ): boolean;
  scrollToBlock(blockId: string, options?: ScrollToBlockOptions): boolean;
  update(options: Partial<KdocEditorVanillaOptions>): void;
  focus(): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  clearHistory(): boolean;
  setBlockPermissions(
    config: BlockPermissionConfig,
    structureConstraint?: KdocStructureConstraint,
  ): void;
  destroy(): void;
}

function resolveMountElement(target: string | HTMLElement): HTMLElement {
  if (typeof target !== "string") return target;
  if (typeof document === "undefined") {
    throw new Error("mountKdocEditor requires a browser DOM environment");
  }
  const el = document.querySelector<HTMLElement>(target);
  if (!el) {
    throw new Error(`mountKdocEditor target selector not found: ${target}`);
  }
  return el;
}

function toProps(
  options: KdocEditorVanillaOptions,
): Omit<KdocEditorProps, "ref"> {
  const { readOnly, editable, mode, ...rest } = options;
  const resolvedEditable =
    readOnly !== undefined ? !readOnly : (editable ?? true);
  return {
    ...rest,
    editable: resolvedEditable,
    mode: mode ?? "edit",
  };
}

/**
 * 零框架 Vanilla DOM 挂载入口：在目标容器挂载可编辑/只读 `@docfabric/kdoc-editor`。
 */
export function mountKdocEditor(
  target: string | HTMLElement,
  options: KdocEditorVanillaOptions = {},
): KdocEditorInstance {
  const hostContainer = resolveMountElement(target);
  const ownerDoc = hostContainer.ownerDocument ?? document;
  const mountNode = ownerDoc.createElement("div");
  mountNode.className = "kdoc-editor-vanilla-host";
  hostContainer.appendChild(mountNode);

  let currentOptions: KdocEditorVanillaOptions = { ...options };
  let destroyed = false;
  const handleRef: { current: KdocEditorHandle | null } = { current: null };
  const root: Root = createRoot(mountNode);

  const renderEditor = (opts: KdocEditorVanillaOptions) => {
    if (destroyed) return;
    const props = toProps(opts);
    const element = React.createElement(KdocEditor, {
      ...props,
      ref: (instance: KdocEditorHandle | null) => {
        handleRef.current = instance;
      },
    });
    try {
      flushSync(() => {
        root.render(element);
      });
    } catch {
      root.render(element);
    }
  };

  renderEditor(currentOptions);

  return {
    getJSON() {
      return handleRef.current?.getJSON() ?? null;
    },
    getKdoc() {
      if (!handleRef.current) {
        throw new Error(
          "KdocEditor instance is not ready or has been destroyed",
        );
      }
      return handleRef.current.getKdoc();
    },
    getHtml() {
      if (!handleRef.current) {
        return "";
      }
      return handleRef.current.getHtml();
    },
    async getHtmlAsync() {
      if (!handleRef.current) return "";
      return await handleRef.current.getHtmlAsync();
    },
    getValue() {
      if (!handleRef.current) {
        throw new Error(
          "KdocEditor instance is not ready or has been destroyed",
        );
      }
      return handleRef.current.getValue();
    },
    setValue(input, format) {
      currentOptions = {
        ...currentOptions,
        value: input,
        ...(format ? { valueFormat: format } : {}),
      };
      return handleRef.current?.setValue(input, format) ?? false;
    },
    setHtml(html) {
      currentOptions = {
        ...currentOptions,
        value: html,
        valueFormat: "html",
      };
      return handleRef.current?.setHtml(html) ?? false;
    },
    setVariant(variant) {
      currentOptions = { ...currentOptions, variant };
      renderEditor(currentOptions);
    },
    setReadOnly(readOnly) {
      currentOptions = {
        ...currentOptions,
        readOnly,
        editable: !readOnly,
      };
      renderEditor(currentOptions);
    },
    insertImage(assetId, altText, assetVersion, sizeHint) {
      handleRef.current?.insertImage(assetId, altText, assetVersion, sizeHint);
    },
    insertExternalImage(src, altText, sizeHint) {
      handleRef.current?.insertExternalImage(src, altText, sizeHint);
    },
    replaceDocument(next, options) {
      return handleRef.current?.replaceDocument(next, options) ?? false;
    },
    scrollToBlock(blockId, options) {
      return handleRef.current?.scrollToBlock(blockId, options) ?? false;
    },
    update(patch) {
      const nextValue = patch.value;
      const nextFormat = patch.valueFormat ?? patch.inputFormat;
      currentOptions = { ...currentOptions, ...patch };
      if (nextValue !== undefined && handleRef.current) {
        handleRef.current.setValue(nextValue, nextFormat);
      }
      renderEditor(currentOptions);
    },
    focus() {
      handleRef.current?.focus();
    },
    undo() {
      handleRef.current?.undo();
    },
    redo() {
      handleRef.current?.redo();
    },
    canUndo() {
      return handleRef.current?.canUndo() ?? false;
    },
    canRedo() {
      return handleRef.current?.canRedo() ?? false;
    },
    clearHistory() {
      return handleRef.current?.clearHistory() ?? false;
    },
    setBlockPermissions(config, structureConstraint) {
      currentOptions = {
        ...currentOptions,
        blockPermissions: config,
        ...(structureConstraint !== undefined ? { structureConstraint } : {}),
      };
      handleRef.current?.setBlockPermissions(config, structureConstraint);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      handleRef.current = null;
      try {
        flushSync(() => {
          root.unmount();
        });
      } catch {
        root.unmount();
      }
      mountNode.remove();
    },
  };
}

export type {
  AttachmentActions,
  AttachmentDisplayRef,
  BlockChromeAdapter,
  BlockCreatedEvent,
  BlockPermissionConfig,
  BlockPermissionDeniedEvent,
  EditorBlockRestriction,
  ImageAssetSizeHint,
  ImageDisplayRef,
  JSONContent,
  KDocDocument,
  KdocEditorChrome,
  KdocEditorInput,
  KdocEditorMode,
  KdocEditorPreset,
  KdocEditorTheme,
  KdocEditorValue,
  KdocEditorValueFormat,
  KdocEditorVariant,
  KdocHtmlImportWarning,
  KdocHostShortcutHandler,
  KdocImageSourceMode,
  KdocImageSrcPolicy,
  KdocInsertKind,
  KdocPreviewHostRef,
  KdocResourceAdapter,
  KdocStructureConstraint,
  ReplaceDocumentOptions,
  ScrollToBlockOptions,
  SectionLifecycleEvent,
};
