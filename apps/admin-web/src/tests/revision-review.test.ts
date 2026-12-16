import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { buildKdocDocumentDiff } from "@docfabric/kdoc-editor/core";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import { HttpEditorService, EditorError } from "../services/editorService.ts";
import { compareRevisions, lineDiff } from "../editor/draftRecovery.ts";

test("RevisionReview: loads exact immutable Revision; subsequent WorkingCopy edits do NOT move or modify review target", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  // Initial review context points to Revision 24 against approved Revision 23
  assert.equal(session.isInReview, true);
  assert.equal(session.reviewRevision, 24);
  assert.equal(session.approvedRevision, 23);

  const rev24 = await service.getRevision("doc-1", "zh-CN", 24);
  assert(rev24, "Revision 24 must exist");
  assert.equal(rev24.revision, 24);
  const originalRev24Body = JSON.stringify(rev24.body);

  // Author edits WorkingCopy afterwards and saves draft
  session.change("Author subsequent edit while in review", session.content());
  await session.save();

  // WorkingCopy updated
  assert.equal(
    service.snapshot?.draft.value.title,
    "Author subsequent edit while in review",
  );

  // But the immutable Revision 24 and review pointer remain unchanged
  const rev24AfterEdit = await service.getRevision("doc-1", "zh-CN", 24);
  assert.equal(JSON.stringify(rev24AfterEdit?.body), originalRev24Body);
  assert.equal(service.snapshot?.editorial.value.reviewRevision, 24);
  assert.equal(service.snapshot?.editorial.value.approvedRevision, 23);
  assert.equal(service.snapshot?.editorial.value.editorialState, "in_review");
});

test("RevisionReview: calculates structured block difference and line-level diff between base and review target", async () => {
  const service = new FixtureEditorService("review");
  await service.load("doc-1", "zh-CN");
  const rev23 = await service.getRevision("doc-1", "zh-CN", 23);
  const rev24 = await service.getRevision("doc-1", "zh-CN", 24);
  assert(rev23 && rev24);

  const diff = compareRevisions(rev23, rev24);
  assert(diff.length > 0, "Differences must be detected");

  // Check kinds: modified block (sso-mod-1), deleted block (sso-del-1), added blocks (sso-add-1, sso-add-code, sso-add-table)
  const modified = diff.find((d) => d.id === "sso-mod-1");
  assert(modified, "sso-mod-1 must be detected as changed");
  assert.equal(modified.kind, "changed");

  const deleted = diff.find((d) => d.id === "sso-del-1");
  assert(deleted, "sso-del-1 must be detected as removed");
  assert.equal(deleted.kind, "removed");

  const added = diff.find((d) => d.id === "sso-add-1");
  assert(added, "sso-add-1 must be detected as added");
  assert.equal(added.kind, "added");

  // Verify line diff
  const lines = lineDiff(modified.local, modified.server);
  assert(lines !== null, "lineDiff must compute lines");
  assert(
    lines.some((l) => l.kind === "local"),
    "Must contain base lines",
  );
  assert(
    lines.some((l) => l.kind === "server"),
    "Must contain target lines",
  );

  // Compare against null base (initial revision)
  const initialDiff = compareRevisions(null, rev24);
  assert(
    initialDiff.every((d) => d.kind === "added"),
    "All blocks are added for initial revision",
  );
});

test("RevisionReview: approve action transitions in_review -> approved, updates approvedRevision and records decision", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  assert.equal(session.canApprove, true);
  await session.approve("符合安全审计规范，准入后续发布候选");

  assert.equal(session.isInReview, false);
  assert.equal(session.approvedRevision, 24);
  assert.equal(session.reviewRevision, null);
  assert.equal(session.isApproved, true);
  assert.equal(session.editorialState, "approved");
  assert.equal(session.snapshot.editorial.value.editorialState, "approved");
  assert.equal(session.draft.expectedApprovedRevision, 24);

  // Author can seamlessly continue editing and saving the working copy in the same session
  session.change("Author next iteration after approval", session.content());
  await session.save();
  assert.equal(session.draft.title, "Author next iteration after approval");
  assert.equal(session.draft.expectedApprovedRevision, 24);

  // Verify decision record
  const decisions = session.decisions;
  const latest = decisions[decisions.length - 1];
  assert.equal(latest.action, "approve");
  assert.equal(latest.revision, 24);
  assert.equal(latest.reason, "符合安全审计规范，准入后续发布候选");
  assert.equal(latest.actorId, "demo-user");
});

test("RevisionReview: return action requires nonblank reason; empty reason rejected; valid reason returns to draft", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  // Empty reason throws
  await assert.rejects(() => session.returnReview(""), /退回理由/);
  await assert.rejects(() => session.returnReview("   "), /退回理由/);

  // Non-empty reason succeeds
  await session.returnReview("请补齐内网 IdP 回调超时的回退说明");

  assert.equal(session.isInReview, false);
  assert.equal(session.snapshot.editorial.value.editorialState, "draft");
  assert.equal(session.reviewRevision, null);
  // Last approved revision is preserved
  assert.equal(session.approvedRevision, 23);

  // Decision recorded
  const latest = session.decisions[session.decisions.length - 1];
  assert.equal(latest.action, "return");
  assert.equal(latest.revision, 24);
  assert.equal(latest.reason, "请补齐内网 IdP 回调超时的回退说明");
});

test("RevisionReview: viewer lacking approve permission cannot approve or return", async () => {
  const service = new FixtureEditorService("review_viewer");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  assert.equal(session.canApprove, false);
  assert.equal(session.snapshot.actions.includes("approve"), false);
});

test("RevisionReview: stale ETag or conflict rejects editorial action and preserves session state", async () => {
  const service = new FixtureEditorService("review_stale");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  await assert.rejects(
    session.approve("意见"),
    (err: unknown) => err instanceof EditorError && err.status === 412,
  );

  // Session remains blocked with conflict and preserves inputs
  assert.equal(session.conflict, true);
  assert.equal(session.blocked, true);
  assert.equal(session.reviewRevision, 24);
  assert.equal(session.approvedRevision, 23);
});

test("RevisionReview: HttpEditorService getRevision and getEditorial send formal queries and headers", async () => {
  const paths: string[] = [];
  const transport: typeof fetch = async (input) => {
    const p = String(input);
    paths.push(p);
    if (p.includes("/revisions")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              documentId: "doc-1",
              locale: "zh-CN",
              revision: 24,
              sourceWorkingCopyVersion: "wc-24",
              title: "SSO 规范",
              audience: "Customer",
              body: {
                schema: "kdoc",
                version: 1,
                type: "document",
                content: [],
              },
            },
          ],
          nextCursor: null,
        }),
        {
          headers: { ETag: '"rev-token"', "Content-Type": "application/json" },
        },
      );
    }
    if (p.includes("/editorial")) {
      return new Response(
        JSON.stringify({
          documentId: "doc-1",
          locale: "zh-CN",
          editorialState: "in_review",
          reviewRevision: 24,
          approvedRevision: 23,
          decisions: [],
        }),
        { headers: { ETag: '"ed-token"', "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  };

  const client = new HttpEditorService(
    "https://core.example",
    "auth-token",
    transport,
  );
  const rev = await client.getRevision("doc-1", "zh-CN", 24);
  assert(rev);
  assert.equal(rev.revision, 24);
  assert(paths[0].includes("revision=24"));

  const ed = await client.getEditorial("doc-1", "zh-CN");
  assert.equal(ed.value.reviewRevision, 24);
  assert.equal(ed.etag, '"ed-token"');
});

test("RevisionReview: compareRevisions and lineDiff handle null/undefined properties and missing block IDs without crashing", () => {
  // lineDiff null safety
  const diffFromUndefined = lineDiff(undefined as any, "test");
  assert(diffFromUndefined && diffFromUndefined.length > 0);
  assert.equal(
    diffFromUndefined.some((l) => l.kind === "server"),
    true,
  );

  const diffToUndefined = lineDiff("test", undefined as any);
  assert(diffToUndefined && diffToUndefined.length > 0);
  assert.equal(
    diffToUndefined.some((l) => l.kind === "local"),
    true,
  );

  assert.doesNotThrow(() => lineDiff(undefined as any, undefined as any));

  // compareRevisions null safety with missing optional properties and missing block IDs
  const revWithMissingProps = {
    revision: 10,
    documentId: "d1",
    locale: "zh-CN",
    sourceWorkingCopyVersion: "wc-1",
    title: "T1",
    audience: "Customer",
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "P1" }] } as any,
        { type: "paragraph", content: [{ type: "text", text: "P2" }] } as any,
      ],
    },
  };
  const revTarget = {
    revision: 11,
    documentId: "d1",
    locale: "zh-CN",
    sourceWorkingCopyVersion: "wc-2",
    title: "T2",
    audience: "Partner",
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "p1",
          content: [{ type: "text", text: "P1-modified" }],
        },
      ],
    },
  };

  const diffs = compareRevisions(revWithMissingProps as any, revTarget as any);
  assert(diffs.length > 0);
  assert(
    diffs.every(
      (d) => typeof d.local === "string" && typeof d.server === "string",
    ),
  );
  assert.doesNotThrow(() => {
    for (const d of diffs) {
      lineDiff(d.local, d.server);
    }
  });
});

test("Draft diff entry: DocumentEditor routes 对比差异 to current WorkingCopy vs approvedRevision and RevisionReview supports __draft__ target", async () => {
  const adminSrcRoot = path.resolve(import.meta.dirname, "..");
  const docEditorSrc = documentEditorSource(
    path.join(adminSrcRoot, "components/editor/DocumentEditor.tsx"),
  );
  const reviewSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/editor/RevisionReview.tsx"),
    "utf8",
  );
  const workbenchSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/editor/ContentReviewWorkbench.tsx"),
    "utf8",
  );

  // Header 「对比差异」 and properties 「对比」 both open draft-vs-approved diff, not approved-vs-previous-revision
  const draftEntryMatches =
    docEditorSrc.match(
      /(?:openReview|onOpenReview)\(\{\s*kind:\s*"draft",\s*baseRevision:\s*s\.approvedRevision \?\? undefined,\s*view:\s*"diff",?\s*\}\)/g,
    ) ?? [];
  assert.equal(
    draftEntryMatches.length,
    2,
    "Both header 对比差异 and properties 对比 must open draft comparison against approvedRevision",
  );
  assert.match(
    docEditorSrc,
    /<RevisionReview[\s\S]*?targetMode=\{selectedReviewKind\}[\s\S]*?session=\{s\}[\s\S]*?if \(info\?\.draftMutated\)/,
  );
  assert.match(
    reviewSrc,
    /if\s*\(externalSession\)\s*\{[\s\S]*?title:\s*externalSession\.draft\.title,[\s\S]*?dirty:\s*externalSession\.dirty,/,
  );

  // ContentReviewWorkbench exposes __draft__ target option & includes all revisions in baseCandidates, while RevisionReview disables approval on draft target
  assert.match(workbenchSrc, /<SelectItem value="__draft__">/);
  assert.match(
    workbenchSrc,
    /isDraftTarget \|\| !targetRev \|\| r\.revision !== targetRev\.revision/,
  );
  assert.match(reviewSrc, /!isDraftTarget &&[\s\S]*?!snapshot\?\.frozen/);

  // Functional check: live unsaved WorkingCopy edit diffs cleanly against approvedRevision
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);
  const approvedRev = await service.getRevision(
    "doc-1",
    "zh-CN",
    session.approvedRevision!,
  );
  assert(approvedRev);

  const tiptapDraft = session.content();
  tiptapDraft.content = [
    ...(tiptapDraft.content ?? []),
    {
      type: "paragraph",
      attrs: { id: "draft-live-edit-1" },
      content: [{ type: "text", text: "当前正在编辑的新增段落" }],
    },
  ];
  session.change("草稿新标题", tiptapDraft);
  assert.equal(session.dirty, true);

  const leftConv = kdocToTiptap(approvedRev.body);
  const rightConv = kdocToTiptap(session.draft.body);
  assert.equal(leftConv.ok, true);
  assert.equal(rightConv.ok, true);
  const diff = buildKdocDocumentDiff(
    (leftConv.ok ? (leftConv.value.content ?? []) : []) as JSONContent[],
    (rightConv.ok ? (rightConv.value.content ?? []) : []) as JSONContent[],
    { enableSimilarityMatch: true, collapseUnchanged: true },
  );
  assert.ok(
    diff.blocks.some(
      (b) => b.blockId === "draft-live-edit-1" && b.status === "added",
    ),
  );
});

test("RevisionReview & DocumentEditor: editorial approve/return immediately triggers onDocumentMutated and WorkspaceMutationChannel to refresh space tree dot", () => {
  const adminSrcRoot = path.resolve(import.meta.dirname, "..");
  const docEditorSrc = documentEditorSource(
    path.join(adminSrcRoot, "components/editor/DocumentEditor.tsx"),
  );
  const reviewSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/editor/RevisionReview.tsx"),
    "utf8",
  );
  const sessionSrc = fs.readFileSync(
    path.join(adminSrcRoot, "editor/editorSession.ts"),
    "utf8",
  );
  const workspaceSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );

  // DocumentEditor shares session={s} with RevisionReview and subscribes s.subscribeMutation(() => onDocumentMutated?.())
  assert.match(
    docEditorSrc,
    /<RevisionReview[\s\S]*?session=\{s\}[\s\S]*?onBack=/,
  );
  assert.match(
    docEditorSrc,
    /s\.subscribeMutation\(\(\)\s*=>\s*\{\s*onDocumentMutated\?\.\(\);?\s*\}\)/,
  );
  assert.match(docEditorSrc, /s\.retryArchive\(\)/);
  assert.match(docEditorSrc, /s\.retrySubmit\(\)/);

  // RevisionReview delegates approve/return to activeSession and emits onDocumentMutated when standalone
  assert.match(
    reviewSrc,
    /const handleApprove = async \(\) => \{[\s\S]*?await activeSession\.approve\([\s\S]*?editorialMutatedRef\.current = true;/,
  );
  assert.match(
    reviewSrc,
    /const handleReturn = async \(\) => \{[\s\S]*?await activeSession\.returnReview\([\s\S]*?editorialMutatedRef\.current = true;/,
  );
  // EditorSession emits mutation events on submit/archive/approve/returnReview & SpaceWorkspaceView subscribes
  assert.match(sessionSrc, /this\.emitMutation\("submitted"\)/);
  assert.match(sessionSrc, /this\.emitMutation\("archived"\)/);
  assert.match(sessionSrc, /this\.emitMutation\("approved"\)/);
  assert.match(sessionSrc, /this\.emitMutation\("returned"\)/);
  assert.match(workspaceSrc, /subscribeDocumentMutations\(/);
});
