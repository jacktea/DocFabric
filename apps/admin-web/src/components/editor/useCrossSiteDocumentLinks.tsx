import { useState } from "react";
import type { KdocEditorProps } from "@docfabric/kdoc-editor";
import type { CrossSiteDocumentLinkRequest } from "@docfabric/kdoc-editor/react";
import {
  HttpEditorService,
  type EditorService,
} from "../../services/editorService.ts";
import {
  CrossSiteDocumentTargetPicker,
  type CrossSiteDocumentPick,
} from "./CrossSiteDocumentTargetPicker.tsx";

export interface CrossSiteBlockPickerState {
  referenceId?: string;
  initial?: CrossSiteDocumentPick;
}

/**
 * P3-T019 cross-site author entry. Ships dark behind the console build flag
 * and only talks to a real Core; the engine carries the KDoc V2 language and
 * the server rejects every V2 write until the authorized switch is enabled.
 */
export function useCrossSiteDocumentLinks(
  service: EditorService,
  projectId: string,
  locale: string,
  editable: boolean,
  onBlockPick: (
    pick: CrossSiteDocumentPick,
    state: CrossSiteBlockPickerState,
  ) => void,
) {
  const [pendingLink, setPendingLink] = useState<{
    projectId: string;
    locale: string;
    request: CrossSiteDocumentLinkRequest;
  } | null>(null);
  const [blockPicker, setBlockPicker] =
    useState<CrossSiteBlockPickerState | null>(null);
  const enabled =
    import.meta.env.VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS === "true" &&
    service instanceof HttpEditorService;
  const linkRequest =
    editable &&
    enabled &&
    pendingLink?.projectId === projectId &&
    pendingLink.locale === locale
      ? pendingLink.request
      : null;
  const editorProps: Pick<
    KdocEditorProps,
    | "documentLinkProject"
    | "onRequestCrossSiteDocumentLink"
    | "onRequestCrossSiteDocumentRef"
  > = enabled
    ? {
        // The V1 clipboard project scope also guards cross-site copying.
        documentLinkProject: projectId,
        onRequestCrossSiteDocumentLink: (request) =>
          setPendingLink({ projectId, locale, request }),
        onRequestCrossSiteDocumentRef: () => setBlockPicker({}),
      }
    : {};
  return {
    enabled,
    editorProps,
    openBlockPicker: setBlockPicker,
    picker: (
      <>
        {linkRequest && (
          <CrossSiteDocumentTargetPicker
            service={service}
            projectId={projectId}
            locale={locale}
            replacing={linkRequest.replacing}
            onClose={() => setPendingLink(null)}
            onPick={(pick) => {
              setPendingLink(null);
              linkRequest.apply(pick);
            }}
          />
        )}
        {enabled && blockPicker && (
          <CrossSiteDocumentTargetPicker
            service={service}
            projectId={projectId}
            locale={locale}
            replacing={Boolean(blockPicker.referenceId)}
            initial={blockPicker.initial}
            onClose={() => setBlockPicker(null)}
            onPick={(pick) => {
              const state = blockPicker;
              setBlockPicker(null);
              onBlockPick(pick, state);
            }}
          />
        )}
      </>
    ),
  };
}
