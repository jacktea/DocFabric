// 共享 KDoc 编辑器构建：外壳只声明内容、限制与回调，具体保存边界由宿主负责。
import { useEditor, type UseEditorOptions } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/core";
import {
  contentForEditor,
  createEditorExtensions,
  type EditorExtensionOptions,
} from "../core/index.ts";

export interface KdocEditorOptions {
  content: JSONContent;
  editable?: boolean;
  extensionOptions?: EditorExtensionOptions;
  ariaLabel?: string;
  role?: string;
  multiline?: boolean;
  className?: string;
  /** 额外 DOM 属性（会覆盖默认属性）。 */
  attributes?: Record<string, string>;
  editorProps?: UseEditorOptions["editorProps"];
  callbacks?: Pick<
    UseEditorOptions,
    | "onCreate"
    | "onUpdate"
    | "onSelectionUpdate"
    | "onTransaction"
    | "onFocus"
    | "onBlur"
    | "onDestroy"
  >;
  /** 传给 Tiptap useEditor 的重建依赖。 */
  deps?: unknown[];
}

export function useKdocEditor({
  content,
  editable = true,
  extensionOptions,
  ariaLabel,
  role,
  multiline = role === "textbox",
  className = "tiptap kdoc-body",
  attributes,
  editorProps,
  callbacks,
  deps = [],
}: KdocEditorOptions): Editor {
  return useEditor(
    {
      extensions: createEditorExtensions(extensionOptions),
      content: contentForEditor(content),
      editable,
      enableContentCheck: true,
      editorProps: {
        ...editorProps,
        attributes: {
          class: className,
          ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
          ...(role ? { role } : {}),
          ...(multiline ? { "aria-multiline": "true" } : {}),
          spellcheck: "false",
          ...attributes,
        },
      },
      ...callbacks,
    },
    deps,
  );
}
