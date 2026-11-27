import { canonicalJsonString } from "./canonicalJson.ts";

export interface FaqSubmissionInput {
  editorialState: "draft" | "in_review" | "approved" | "archived";
  approvedRevision: number | null;
  approvedSnapshot: {
    question: string;
    audience: string;
    answer: unknown;
  } | null;
  draft: {
    question: string;
    audience: string;
    answer: unknown | null;
  };
  writable: boolean;
  previewMode: boolean;
}

export interface FaqSubmissionResult {
  hasUnapprovedChanges: boolean;
  canSubmit: boolean;
  submitReady: boolean;
}

/**
 * Mirrors DocumentEditor's EditorSession submission and sync rules for FAQ:
 * only draft/approved states may submit, and an approved FAQ with no changes
 * relative to its approved revision keeps submit disabled.
 */
export function faqSubmissionState(
  input: FaqSubmissionInput,
): FaqSubmissionResult {
  let hasUnapprovedChanges = true;
  if (input.approvedRevision !== null) {
    if (input.approvedSnapshot && input.draft.answer !== null) {
      hasUnapprovedChanges =
        input.draft.question.trim() !== input.approvedSnapshot.question ||
        input.draft.audience !== input.approvedSnapshot.audience ||
        canonicalJsonString(input.draft.answer) !==
          canonicalJsonString(input.approvedSnapshot.answer);
    }
  }
  const canSubmit =
    input.writable &&
    !input.previewMode &&
    (input.editorialState === "draft" || input.editorialState === "approved");
  return {
    hasUnapprovedChanges,
    canSubmit,
    submitReady: canSubmit && hasUnapprovedChanges,
  };
}

export interface SnippetRevisionSummary {
  revision: number;
  body: unknown;
  approvedAt: string | null;
}

export interface SnippetSubmissionInput {
  approvedRevision: number | null;
  approvedSnapshot: SnippetRevisionSummary | null;
  latestRevision: SnippetRevisionSummary | null;
  currentBody: unknown | null;
  dirty: boolean;
  fallbackDirty?: boolean;
  writable: boolean;
  previewMode: boolean;
}

export interface SnippetSubmissionResult {
  hasUnapprovedChanges: boolean;
  matchesLatestPendingRevision: boolean;
  canSubmit: boolean;
  submitReady: boolean;
}

/**
 * Mirrors DocumentEditor's submission gating for Snippets:
 * disables submission when content matches the active approved revision
 * or when it already matches the latest pending unapproved revision.
 */
export function snippetSubmissionState(
  input: SnippetSubmissionInput,
): SnippetSubmissionResult {
  let hasUnapprovedChanges = true;
  if (input.approvedRevision !== null) {
    if (input.approvedSnapshot && input.currentBody !== null) {
      hasUnapprovedChanges =
        canonicalJsonString(input.currentBody) !==
        canonicalJsonString(input.approvedSnapshot.body);
    } else {
      hasUnapprovedChanges = input.dirty || (input.fallbackDirty ?? true);
    }
  }

  const matchesLatestPendingRevision =
    input.latestRevision !== null &&
    input.latestRevision.approvedAt === null &&
    input.currentBody !== null &&
    canonicalJsonString(input.currentBody) ===
      canonicalJsonString(input.latestRevision.body);

  const canSubmit = input.writable && !input.previewMode;
  return {
    hasUnapprovedChanges,
    matchesLatestPendingRevision,
    canSubmit,
    submitReady:
      canSubmit && hasUnapprovedChanges && !matchesLatestPendingRevision,
  };
}
