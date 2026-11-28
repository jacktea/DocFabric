import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  faqSubmissionState,
  snippetSubmissionState,
} from "../utils/editorialSync.ts";

const repoRoot = resolve(import.meta.dirname, "../../../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(repoRoot, relPath), "utf8");
}

const kdocParagraph = (id: string, text: string) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id,
      content: [{ type: "text", text }],
    },
  ],
});

test("faqSubmissionState mirrors DocumentEditor: disables submit when unchanged or in_review, enables on edit", () => {
  const approvedAnswer = kdocParagraph("p1", "Initial answer");

  // Synced approved FAQ -> submitReady must be false
  const synced = faqSubmissionState({
    editorialState: "approved",
    approvedRevision: 2,
    approvedSnapshot: {
      question: "How to SSO?",
      audience: "Customer",
      answer: approvedAnswer,
    },
    draft: {
      question: "  How to SSO? ",
      audience: "Customer",
      answer: kdocParagraph("p1", "Initial answer"),
    },
    writable: true,
    previewMode: false,
  });
  assert.equal(synced.hasUnapprovedChanges, false);
  assert.equal(synced.canSubmit, true);
  assert.equal(synced.submitReady, false);

  // Key order difference in KDoc JSON does not count as an unapproved change
  const reorderedKeys = faqSubmissionState({
    editorialState: "approved",
    approvedRevision: 2,
    approvedSnapshot: {
      question: "How to SSO?",
      audience: "Customer",
      answer: { type: "document", version: 1, schema: "kdoc", content: [] },
    },
    draft: {
      question: "How to SSO?",
      audience: "Customer",
      answer: { content: [], schema: "kdoc", type: "document", version: 1 },
    },
    writable: true,
    previewMode: false,
  });
  assert.equal(reorderedKeys.hasUnapprovedChanges, false);
  assert.equal(reorderedKeys.submitReady, false);

  // Edit question / audience / answer -> submitReady flips true
  const edited = faqSubmissionState({
    editorialState: "approved",
    approvedRevision: 2,
    approvedSnapshot: {
      question: "How to SSO?",
      audience: "Customer",
      answer: approvedAnswer,
    },
    draft: {
      question: "How to configure SSO?",
      audience: "Customer",
      answer: approvedAnswer,
    },
    writable: true,
    previewMode: false,
  });
  assert.equal(edited.hasUnapprovedChanges, true);
  assert.equal(edited.submitReady, true);

  // In-review state -> cannot submit even with draft edits
  const inReview = faqSubmissionState({
    editorialState: "in_review",
    approvedRevision: 2,
    approvedSnapshot: {
      question: "How to SSO?",
      audience: "Customer",
      answer: approvedAnswer,
    },
    draft: {
      question: "Edited while in review",
      audience: "Customer",
      answer: approvedAnswer,
    },
    writable: true,
    previewMode: false,
  });
  assert.equal(inReview.canSubmit, false);
  assert.equal(inReview.submitReady, false);

  // Never-approved draft -> initial submit allowed
  const freshDraft = faqSubmissionState({
    editorialState: "draft",
    approvedRevision: null,
    approvedSnapshot: null,
    draft: {
      question: "Brand new FAQ",
      audience: "Customer",
      answer: approvedAnswer,
    },
    writable: true,
    previewMode: false,
  });
  assert.equal(freshDraft.hasUnapprovedChanges, true);
  assert.equal(freshDraft.submitReady, true);
});

test("snippetSubmissionState disables submit when matching approved revision or latest pending revision", () => {
  const approvedBody = kdocParagraph("s1", "Approved snippet");
  const pendingBody = kdocParagraph("s1", "Updated pending snippet");

  // Synced with approved revision #1 -> disabled
  const synced = snippetSubmissionState({
    approvedRevision: 1,
    approvedSnapshot: {
      revision: 1,
      body: approvedBody,
      approvedAt: "2026-11-27T00:00:00Z",
    },
    latestRevision: {
      revision: 1,
      body: approvedBody,
      approvedAt: "2026-11-27T00:00:00Z",
    },
    currentBody: kdocParagraph("s1", "Approved snippet"),
    dirty: false,
    fallbackDirty: false,
    writable: true,
    previewMode: false,
  });
  assert.equal(synced.hasUnapprovedChanges, false);
  assert.equal(synced.submitReady, false);

  // Edited away from approved revision #1 -> enabled
  const edited = snippetSubmissionState({
    approvedRevision: 1,
    approvedSnapshot: {
      revision: 1,
      body: approvedBody,
      approvedAt: "2026-11-27T00:00:00Z",
    },
    latestRevision: {
      revision: 1,
      body: approvedBody,
      approvedAt: "2026-11-27T00:00:00Z",
    },
    currentBody: pendingBody,
    dirty: false,
    fallbackDirty: true,
    writable: true,
    previewMode: false,
  });
  assert.equal(edited.hasUnapprovedChanges, true);
  assert.equal(edited.matchesLatestPendingRevision, false);
  assert.equal(edited.submitReady, true);

  // Already frozen as pending revision #2 and not modified since -> disabled
  const alreadyFrozen = snippetSubmissionState({
    approvedRevision: 1,
    approvedSnapshot: {
      revision: 1,
      body: approvedBody,
      approvedAt: "2026-11-27T00:00:00Z",
    },
    latestRevision: {
      revision: 2,
      body: pendingBody,
      approvedAt: null,
    },
    currentBody: kdocParagraph("s1", "Updated pending snippet"),
    dirty: false,
    fallbackDirty: true,
    writable: true,
    previewMode: false,
  });
  assert.equal(alreadyFrozen.matchesLatestPendingRevision, true);
  assert.equal(alreadyFrozen.submitReady, false);

  // Never-approved snippet with no revisions yet -> enabled
  const fresh = snippetSubmissionState({
    approvedRevision: null,
    approvedSnapshot: null,
    latestRevision: null,
    currentBody: approvedBody,
    dirty: false,
    fallbackDirty: true,
    writable: true,
    previewMode: false,
  });
  assert.equal(fresh.hasUnapprovedChanges, true);
  assert.equal(fresh.submitReady, true);
});

test("SitePublicationTab omits redundant active badge, PublicationHistory sorts descending, and FaqEditorView uses Document-style header bar", () => {
  const pubTab = readRepoFile(
    "apps/admin-web/src/components/sites/SitePublicationTab.tsx",
  );
  assert.doesNotMatch(pubTab, /线上服务使用此快照/);

  const historyBackend = readRepoFile(
    "backend/internal/core/publication_history.go",
  );
  assert.match(historyBackend, /ORDER BY build_no DESC, id COLLATE "C" DESC/);

  const historyPanel = readRepoFile(
    "apps/admin-web/src/components/sites/PublicationHistoryPanel.tsx",
  );
  assert.match(historyPanel, /orderedHistoryItems/);

  const faqView = readRepoFile(
    "apps/admin-web/src/components/faqs/FaqEditorView.tsx",
  );
  const headerView = readRepoFile(
    "apps/admin-web/src/components/editor/ContentEditorHeader.tsx",
  );
  assert.match(faqView, /data-testid="faq-locale-dropdown-trigger"/);
  assert.match(faqView, /testId:\s*"faq-unapproved-changes-badge"/);
  assert.match(faqView, /testId:\s*"faq-approved-synced-badge"/);
  assert.match(headerView, /data-testid=\{syncBadge\.testId\}/);
  assert.match(faqView, /faqSubmitState\.submitReady/);
});
