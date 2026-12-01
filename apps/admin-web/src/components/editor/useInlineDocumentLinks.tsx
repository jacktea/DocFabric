import { useState } from "react";
import type { KdocEditorProps } from "@docfabric/kdoc-editor";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import type { DocumentLinkRequest } from "@docfabric/kdoc-editor/react";
import {
  HttpEditorService,
  type EditorService,
} from "../../services/editorService.ts";
import {
  isDocumentLinkFlagEnabled,
  type CurrentDocumentContext,
} from "../../editor/documentReference.ts";
import { DocumentReferencePicker } from "./DocumentReferencePicker.tsx";

export function useInlineDocumentLinks(
  service: EditorService,
  projectId: string,
  locale: string,
  editable: boolean,
  getCurrentDocument?: () => CurrentDocumentContext,
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null,
) {
  const [pending, setPending] = useState<{
    projectId: string;
    locale: string;
    request: DocumentLinkRequest;
  } | null>(null);
  const enabled =
    isDocumentLinkFlagEnabled(
      import.meta.env.VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS,
    ) && service instanceof HttpEditorService;
  const request =
    editable &&
    enabled &&
    pending?.projectId === projectId &&
    pending.locale === locale
      ? pending.request
      : null;
  const editorProps: Pick<
    KdocEditorProps,
    "documentLinkProject" | "onRequestDocumentLink"
  > = enabled
    ? {
        documentLinkProject: projectId,
        onRequestDocumentLink: (request) =>
          setPending({ projectId, locale, request }),
      }
    : {};
  return {
    editorProps,
    picker: request && (
      <DocumentReferencePicker
        service={service}
        projectId={projectId}
        locale={locale}
        currentDocument={getCurrentDocument?.()}
        previewHost={previewHost}
        replacing={request.replacing}
        allowWholeDocument
        onClose={() => setPending(null)}
        onPick={(documentId, blockId) => {
          setPending(null);
          // blockId null means the whole document; the mark omits the attr.
          request.apply(blockId ? { documentId, blockId } : { documentId });
        }}
      />
    ),
  };
}
