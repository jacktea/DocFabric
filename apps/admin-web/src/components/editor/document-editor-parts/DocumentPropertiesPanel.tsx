import type { Dispatch, ReactNode, SetStateAction } from "react";

import type {
  CurrentDraftPanelData,
  CurrentDraftPanelEntry,
} from "../../../editor/documentReferencesPanel.ts";
import type { ReviewViewMode } from "../revisionFullText.ts";
import type {
  DocumentGovernance,
  DocumentHealth,
} from "../../../services/editorService.ts";
import type { EditorSession } from "../../../editor/editorSession.ts";
import type { CoreProjectMember } from "../../../services/teamService.ts";
import type {
  DeletedDocumentVariantSummary,
  TrashService,
} from "../../../services/trashService.ts";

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
  | "import_overwrite";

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

export interface DocumentPropertiesPanelProps {
  s: EditorSession;
  d: EditorSession["snapshot"]["draft"]["value"];
  projectId: string;
  previewMode: boolean;
  orderedVariants: EditorSession["snapshot"]["document"]["variants"];
  deletedVariantsExpanded: boolean;
  setDeletedVariantsExpanded: Dispatch<SetStateAction<boolean>>;
  restoreVariantBusyLocale: string | null;
  setRestoreVariantBusyLocale: Dispatch<SetStateAction<string | null>>;
  purgeVariantBusy: boolean;
  setPurgeDeletedVariantTarget: Dispatch<
    SetStateAction<DeletedDocumentVariantSummary | null>
  >;
  setPurgeVariantError: Dispatch<SetStateAction<string | null>>;
  setDeleteVariantTarget: Dispatch<SetStateAction<DeleteVariantTarget | null>>;
  members: CoreProjectMember[];
  membersState: "loading" | "ready" | "error";
  setMembersAttempt: Dispatch<SetStateAction<number>>;
  governance: DocumentGovernance;
  governanceDirty: boolean;
  governanceFieldsId: string;
  govOwner: string | null;
  setGovOwner: Dispatch<SetStateAction<string | null>>;
  govReviewDate: string;
  setGovReviewDate: Dispatch<SetStateAction<string>>;
  govExpirationDate: string;
  setGovExpirationDate: Dispatch<SetStateAction<string>>;
  govSlug: string;
  setGovSlug: Dispatch<SetStateAction<string>>;
  govBusy: boolean;
  govError: string;
  setGovError: Dispatch<SetStateAction<string>>;
  govSaved: string;
  setGovSaved: Dispatch<SetStateAction<string>>;
  saveGovernance: () => Promise<void>;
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
  setSelectedReviewKind: Dispatch<SetStateAction<"revision" | "draft">>;
  setSelectedReviewRev: Dispatch<SetStateAction<number | undefined>>;
  setSelectedBaseRev: Dispatch<SetStateAction<number | undefined>>;
  setSelectedReviewView: Dispatch<SetStateAction<ReviewViewMode>>;
  setViewMode: Dispatch<SetStateAction<"editor" | "review">>;
  onSwitchLocale?: (locale: string) => void;
  onOpenMoveModal?: () => void;
  onDocumentMutated?: () => void;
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
