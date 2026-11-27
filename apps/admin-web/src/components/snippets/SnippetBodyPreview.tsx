import { Alert, AlertDescription } from "@docfabric/ui";
import { useEffect, useMemo } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { kdocToTiptap, type TiptapDocument } from "@docfabric/kdoc-tiptap";
import type { SnippetBody } from "../../services/snippetService.ts";
import {
  contentForEditor,
  createEditorExtensions,
  editorExtensions,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import "@docfabric/kdoc-editor/styles.css";

/** Adapter boundary: fail closed on unknown/invalid KDoc instead of rendering guesses. */
export function snippetBodyToTiptap(body: SnippetBody): TiptapDocument {
  const r = kdocToTiptap(body);
  if (!r.ok)
    throw new Error(
      "KDoc 无法安全加载：" +
        r.issues.map((i) => i.path + " " + i.message).join("; "),
    );
  return r.value;
}

/** Read-only rendering of one exact KDoc body (draft or immutable revision). */
export const SnippetBodyPreview: React.FC<{
  body: SnippetBody;
  ariaLabel?: string;
  /**
   * 显示期解析上下文（素材 service）；缺省时图片/附件按占位卡渲染。
   * 预览与编辑器共用同一套 NodeView，图片会解析为真实预览字节。
   */
  imageDisplay?: ImageDisplayRef;
  attachmentDisplay?: AttachmentDisplayRef;
  /** 可选宿主解析上下文，用于真实展开嵌套 snippetRef / documentRef。 */
  previewHost?: KdocPreviewHostRef;
}> = ({
  body,
  ariaLabel = "片段内容预览",
  imageDisplay,
  attachmentDisplay,
  previewHost,
}) => {
  const content = useMemo(() => {
    try {
      return {
        ok: true as const,
        value: contentForEditor(snippetBodyToTiptap(body)),
      };
    } catch (e) {
      return { ok: false as const, message: (e as Error).message };
    }
  }, [body]);
  // 有显示上下文时走与编辑器相同的扩展集（图片/附件/嵌套引用真实渲染），
  // 否则退回纯文本占位集（离线/无素材服务的场景）。
  const extensions = useMemo(
    () =>
      imageDisplay || attachmentDisplay || previewHost
        ? createEditorExtensions({
            imageDisplay,
            attachmentDisplay,
            previewHost,
          })
        : editorExtensions,
    [imageDisplay, attachmentDisplay, previewHost],
  );
  const editor = useEditor(
    {
      extensions,
      content: content.ok
        ? content.value
        : { type: "doc", content: [{ type: "paragraph" }] },
      editable: false,
      enableContentCheck: true,
      editorProps: {
        attributes: {
          class: "tiptap kdoc-body",
          "aria-label": ariaLabel,
          role: "article",
          spellcheck: "false",
        },
      },
    },
    [content, extensions],
  );
  useEffect(() => {
    editor?.setEditable(false);
  }, [editor]);
  if (!content.ok)
    return (
      <Alert variant="destructive">
        <AlertDescription>{content.message}</AlertDescription>
      </Alert>
    );
  if (!editor) return null;
  return (
    <EditorContent
      editor={editor}
      className="snippet-body-preview select-text"
    />
  );
};
