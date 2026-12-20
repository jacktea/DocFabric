import type { Dispatch, ReactNode, SetStateAction } from "react";

import type {
  CurrentDraftPanelData,
  CurrentDraftPanelEntry,
} from "../../../editor/documentReferencesPanel.ts";
import type { ReviewViewMode } from "../revisionFullText.ts";
import type { DocumentHealth } from "../../../services/editorService.ts";
import type { EditorSession } from "../../../editor/editorSession.ts";
import type {
  DeletedDocumentVariantSummary,
  TrashService,
} from "../../../services/trashService.ts";
import type { useDocumentGovernance } from "./useDocumentGovernance.ts";
import type { useDocumentMembers } from "./useDocumentMembers.ts";

export type EditorModalKind =
  | "submit"
  | "archive"
  | "history"
  | "compare"
  | "add_variant"
  | "translate_variant"
  | "document_ai"
  | "generate_faq"
  | "duplicate"
  | "delete_document"
  | "edit_reference"
  | "import_overwrite"
  | "save_template";

export type SelectedReference = {
  type: string;
  id?: string;
  assetId?: string;
  altText?: string;
  snippetId?: string;
  revision?: number;
  documentId?: string;
  apiDefinitionId?: string;
  operationId?: string;
  provider?: string;
  resourceId?: string;
};

export type DeleteVariantTarget = {
  locale: string;
  title: string;
  editorialState: string;
  approvedRevision: number | null;
  reviewRevision: number | null;
};

export interface OpenReviewNavigation {
  kind: "revision" | "draft";
  revision?: number;
  baseRevision?: number;
  view?: ReviewViewMode;
}

export interface VariantTrashController {
  deletedVariantsExpanded: boolean;
  setDeletedVariantsExpanded: Dispatch<SetStateAction<boolean>>;
  restoreVariantBusyLocale: string | null;
  setRestoreVariantBusyLocale: Dispatch<SetStateAction<string | null>>;
  deleteVariantTarget: DeleteVariantTarget | null;
  setDeleteVariantTarget: Dispatch<SetStateAction<DeleteVariantTarget | null>>;
  purgeDeletedVariantTarget: DeletedDocumentVariantSummary | null;
  setPurgeDeletedVariantTarget: Dispatch<
    SetStateAction<DeletedDocumentVariantSummary | null>
  >;
  purgeVariantBusy: boolean;
  setPurgeVariantBusy: Dispatch<SetStateAction<boolean>>;
  purgeVariantError: string | null;
  setPurgeVariantError: Dispatch<SetStateAction<string | null>>;
}

export interface DocumentReferencesController {
  health: DocumentHealth | null;
  healthState: "loading" | "ready" | "error";
  healthRefreshing: boolean;
  setHealthAttempt: Dispatch<SetStateAction<number>>;
  refPanelTab: "current" | "other";
  setRefPanelTab: Dispatch<SetStateAction<"current" | "other">>;
  currentDraftPanel: CurrentDraftPanelData;
  otherHealthContexts: DocumentHealth["contexts"];
  otherBrokenCount: number;
  expandedRefIds: Record<string, boolean>;
  externalLinksExpanded: boolean;
  setExternalLinksExpanded: Dispatch<SetStateAction<boolean>>;
  refTargetNames: Record<string, string>;
  snippetApproved: Record<string, number[] | null>;
  detachingBlockId: string | null;
  toggleRefIdDetails: (key: string) => void;
  locateInCurrentDraft: (blockId: string) => void;
  locateInOtherContext: (
    context: DocumentHealth["contexts"][number],
    issue: DocumentHealth["contexts"][number]["issues"][number],
  ) => void;
  resolveEntryTitle: (entry: CurrentDraftPanelEntry) => string;
  openTargetResource: (
    referenceType: string,
    targetId: string,
    anchor: string | null,
    targetLocale: string,
  ) => void;
  updateSnippetRefRevision: (blockId: unknown, revision: number) => void;
  handleDetachSnippetRefFromPanel: (
    blockId: string,
    snippetId: string,
    revision: number,
  ) => void;
}

export interface DocumentPropertiesPanelProps {
  s: EditorSession;
  d: EditorSession["snapshot"]["draft"]["value"];
  projectId: string;
  previewMode: boolean;
  orderedVariants: EditorSession["snapshot"]["document"]["variants"];
  variantTrash: VariantTrashController;
  members: ReturnType<typeof useDocumentMembers>;
  governance: ReturnType<typeof useDocumentGovernance>;
  references: DocumentReferencesController;
  historyOpen: () => Promise<void>;
  refresh: () => void;
  renderDocumentAiMenu: (placement: "bar" | "properties") => ReactNode;
  trashService: TrashService;
  setModal: Dispatch<SetStateAction<EditorModalKind | null>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setAssetPickerMode: Dispatch<
    SetStateAction<
      "insert" | "replace" | "insert-attachment" | "replace-attachment" | null
    >
  >;
  setSelectedRef: Dispatch<SetStateAction<SelectedReference | null>>;
  onOpenReview: (nav: OpenReviewNavigation) => void;
  onSwitchLocale?: (locale: string) => void;
  onOpenMoveModal?: () => void;
}

import { DocumentBasicStatusSection } from "./DocumentBasicStatusSection.tsx";
import { DocumentLocationMetadataSection } from "./DocumentLocationMetadataSection.tsx";
import { DocumentGovernanceSection } from "./DocumentGovernanceSection.tsx";
import { DocumentDependencySection } from "./DocumentDependencySection.tsx";

export function DocumentPropertiesPanel(props: DocumentPropertiesPanelProps) {
  return (
    <>
      <DocumentBasicStatusSection props={props} />
      <DocumentLocationMetadataSection props={props} />
      <DocumentGovernanceSection props={props} />
      <DocumentDependencySection props={props} />
    </>
  );
}
