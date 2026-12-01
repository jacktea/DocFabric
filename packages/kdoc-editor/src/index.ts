// Package root: hosts consume only the editor shell and its public types.
// Internal chrome widgets stay behind the `@docfabric/kdoc-editor/react`
// subpath so the package boundary keeps workflow UI in the host.
export { KdocEditor } from "./react/KdocEditor.tsx";
export type {
  AnnotationAnchor,
  AnnotationAnchorContext,
  AnnotationAnchorContextSource,
  AnnotationBlockAnchor,
  AnnotationClickHit,
  AnnotationCreateRequest,
  AnnotationCreateSource,
  AnnotationHighlightRange,
  AnnotationSelectContext,
  AnnotationTextRangeAnchor,
  AnnotationThreadInput,
  AnnotationThreadStatus,
  KdocAiAction,
  KdocAiAuthoringRequest,
  KdocAiContextMeta,
  KdocAiStreamHandlers,
  KdocAiTone,
  KdocAssetRequest,
  KdocEditorAiAssistant,
  KdocEditorChrome,
  KdocEditorHandle,
  KdocEditorMode,
  KdocEditorProps,
  KdocInsertKind,
  ResolvedAnnotationAnchor,
  ResolvedAnnotationState,
  ResolvedAnnotationTier,
  SnippetCopyResult,
} from "./react/KdocEditor.tsx";
