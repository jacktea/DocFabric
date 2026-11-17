import { Alert, AlertDescription } from "@docfabric/ui";
import { useEffect, useMemo } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { kdocToTiptap, type TiptapDocument } from "@docfabric/kdoc-tiptap";
import type { SnippetBody } from "../../services/snippetService.ts";
import {
  contentForEditor,
  editorExtensions,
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
}> = ({ body, ariaLabel = "片段内容预览" }) => {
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
  const editor = useEditor(
    {
      extensions: editorExtensions,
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
    [content],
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
