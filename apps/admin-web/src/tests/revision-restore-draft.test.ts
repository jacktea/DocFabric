import { FixtureFaqService } from "../fixtures/services/faqServiceFixture.ts";
import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
// 历史修订还原为当前草稿（User requested feature）。
// 业务不变量：还原只覆盖 WorkingCopy，不创建 Revision、不移动批准/审核指针；
// 并发 ETag 与批准基准仍由服务端强校验；Document / FAQ / Snippet 三处入口一致。

import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";

import { formatRestoreRevisionError } from "../editor/restoreRevision.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const readSrc = (rel: string) =>
  documentEditorSource(path.join(adminRoot, "src", rel));

test("Document: restoring a historical Revision overwrites WorkingCopy without creating a Revision or moving the approval pointer", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);
  const target = await service.getRevision("doc-1", "zh-CN", 23);
  assert(target, "Revision 23 must exist");
  const revisionsBefore = service.revisions.length;
  const editorialBefore = structuredClone(service.snapshot!.editorial.value);
  const draftEtagBefore = service.snapshot!.draft.etag;
  assert(
    JSON.stringify(session.draft.body) !== JSON.stringify(target.body) ||
      session.draft.title !== target.title,
    "fixture must start with a WorkingCopy that differs from the restore target",
  );

  assert.equal(session.canRestoreRevision, true);
  await session.restoreFromRevision(target);

  assert.equal(session.dirty, false);
  assert.equal(session.draft.title, target.title);
  assert.equal(session.draft.audience, target.audience);
  assert.deepEqual(session.draft.body, target.body);
  assert.equal(session.draft.expectedApprovedRevision, 23);
  // Server-side WorkingCopy now holds the restored snapshot under a new ETag.
  assert.equal(service.snapshot!.draft.value.title, target.title);
  assert.deepEqual(service.snapshot!.draft.value.body, target.body);
  assert.notEqual(service.snapshot!.draft.etag, draftEtagBefore);
  // Immutability: no new Revision, no editorial/approval mutation.
  assert.equal(service.revisions.length, revisionsBefore);
  assert.deepEqual(service.snapshot!.editorial.value, editorialBefore);
  assert.equal(session.approvedRevision, 23);
});

test("Document: restore is refused while the session is blocked or read-only", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);
  const target = await service.getRevision("doc-1", "zh-CN", 23);
  assert(target);

  session.blocked = true;
  assert.equal(session.canRestoreRevision, false);
  await assert.rejects(() => session.restoreFromRevision(target!));

  session.blocked = false;
  session.snapshot.frozen = true;
  assert.equal(session.canRestoreRevision, false);
  await assert.rejects(() => session.restoreFromRevision(target!));

  // Restoring another locale/document snapshot into this session is refused
  // before any save is attempted.
  session.snapshot.frozen = false;
  await assert.rejects(
    () => session.restoreFromRevision({ ...target!, locale: "en-US" }),
    /当前文档、当前语言/,
  );
});

test("FAQ: restoring a historical Revision updates only the WorkingCopy content", async () => {
  const service = new FixtureFaqService();
  const draft = await service.getFaqWorkingCopy("faq-sso-config", "zh-CN");
  const revisions = await service.listFaqRevisions("faq-sso-config", "zh-CN");
  const target = revisions.find((r) => r.revision === 3);
  assert(target, "FAQ Revision 3 must exist");
  const editorialBefore = await service.getFaqEditorial(
    "faq-sso-config",
    "zh-CN",
  );

  const saved = await service.saveFaqWorkingCopy(
    "faq-sso-config",
    "zh-CN",
    {
      expectedApprovedRevision: draft.value.approvedRevision,
      question: target!.question,
      audience: target!.audience,
      answer: structuredClone(target!.answer),
    },
    draft.etag,
  );

  assert.equal(saved.value.question, target!.question);
  assert.equal(saved.value.audience, target!.audience);
  assert.deepEqual(saved.value.answer, target!.answer);
  assert.equal(saved.value.approvedRevision, draft.value.approvedRevision);
  assert.notEqual(
    saved.value.workingCopyVersion,
    draft.value.workingCopyVersion,
  );
  assert.equal(
    (await service.listFaqRevisions("faq-sso-config", "zh-CN")).length,
    revisions.length,
    "restore must not create a FAQ Revision",
  );
  assert.deepEqual(
    await service.getFaqEditorial("faq-sso-config", "zh-CN"),
    editorialBefore,
    "restore must not move FAQ review/approval pointers",
  );
});

test("Snippet: restoring a historical Revision updates only the WorkingCopy body", async () => {
  const service = new FixtureSnippetService();
  const draft = await service.getSnippetDraft(
    "snp-security-disclaimer",
    "zh-CN",
  );
  const revisions = await service.listSnippetRevisions(
    "snp-security-disclaimer",
    "zh-CN",
  );
  const target = revisions.find((r) => r.revision === 2);
  assert(target, "Snippet Revision 2 must exist");

  const saved = await service.saveSnippetDraft(
    "snp-security-disclaimer",
    "zh-CN",
    {
      body: structuredClone(target!.body),
      expectedApprovedRevision: draft.value.approvedRevision,
    },
    draft.etag,
  );

  assert.deepEqual(saved.value.body, target!.body);
  assert.equal(saved.value.approvedRevision, draft.value.approvedRevision);
  assert.notEqual(
    saved.value.workingCopyVersion,
    draft.value.workingCopyVersion,
  );
  assert.equal(
    (await service.listSnippetRevisions("snp-security-disclaimer", "zh-CN"))
      .length,
    revisions.length,
    "restore must not create a Snippet Revision",
  );
  // Consumers stay pinned to their exact approved revision (no silent upgrade).
  const display = await service.getSnippetDisplayState(
    "snp-security-disclaimer",
    "zh-CN",
  );
  assert.equal(display.lifecycle, "active");
  assert.equal(display.approvedRevision, draft.value.approvedRevision);
});

test("Restore error copy maps 409/412 to conflict guidance and 422 to invalid references", () => {
  const conflict = Object.assign(new Error("stale"), { status: 412 });
  assert.match(formatRestoreRevisionError(conflict), /409\/412/);
  const invalid = Object.assign(new Error("bad"), { status: 422 });
  assert.match(formatRestoreRevisionError(invalid), /422/);
});

test("UI wiring: history modal, review workbench and all three editors expose restore-to-draft", () => {
  const history = readSrc("components/editor/RevisionHistoryModal.tsx");
  assert.match(history, /onRestoreRevision/);
  assert.match(history, /还原为草稿/);

  const workbench = readSrc("components/editor/ContentReviewWorkbench.tsx");
  assert.match(workbench, /restoreAction/);
  assert.match(workbench, /还原为草稿/);

  const dialog = readSrc("components/editor/RestoreRevisionDialog.tsx");
  assert.match(dialog, /不会创建新的修订/);
  assert.match(dialog, /确认还原为草稿/);

  const documentEditor = readSrc("components/editor/DocumentEditor.tsx");
  assert.match(documentEditor, /restoreFromRevision/);
  assert.match(documentEditor, /<RestoreRevisionDialog\b/);
  assert.match(documentEditor, /onRestoreRevision=/);

  const faq = readSrc("components/faqs/FaqEditorView.tsx");
  const faqSession = readSrc("editor/faqEditorSession.ts");
  assert.match(faq, /confirmRestoreNow/);
  assert.match(faqSession, /restoreFromRevision[\s\S]*?saveFaqWorkingCopy\(/);
  assert.match(faq, /<RestoreRevisionDialog\b/);
  assert.match(faq, /restoreAction=/);

  const snippet = readSrc("components/snippets/SnippetEditorView.tsx");
  const snippetSession = readSrc("editor/snippetEditorSession.ts");
  assert.match(snippet, /session\.restoreFromRevision\(/);
  assert.match(snippetSession, /restoreFromRevision[\s\S]*?saveSnippetDraft\(/);
  assert.match(snippet, /<RestoreRevisionDialog\b/);
  assert.match(snippet, /restoreAction=/);

  const review = readSrc("components/editor/RevisionReview.tsx");
  assert.match(review, /restoreAction=/);
  assert.match(review, /draftMutated: true/);
});
