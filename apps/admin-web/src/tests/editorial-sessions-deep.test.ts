import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AutosaveScheduler,
  WorkspaceMutationChannel,
  computeInitialReviewSelection,
  selectReviewBase,
  selectReviewTarget,
  subscribeDocumentMutations,
  type DocumentMutationEvent,
} from "../editor/contentSessionPrimitives.ts";
import { EditorSession } from "../editor/editorSession.ts";
import { FaqEditorSession } from "../editor/faqEditorSession.ts";
import { SnippetEditorSession } from "../editor/snippetEditorSession.ts";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { FixtureFaqService } from "../fixtures/services/faqServiceFixture.ts";
import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
import { FixtureTrashService } from "../fixtures/services/trashServiceFixture.ts";
import type { SnippetService } from "../services/snippetService.ts";

test("WorkspaceMutationChannel isolates listener failures and unsubscribe stops delivery", () => {
  const channel = new WorkspaceMutationChannel();
  const seen: DocumentMutationEvent[] = [];

  const unsubBad = channel.subscribe(() => {
    throw new Error("boom listener");
  });
  const unsubGood = channel.subscribe((ev) => {
    seen.push(ev);
  });

  channel.emit({
    projectId: "proj-1",
    spaceId: "space-1",
    documentId: "doc-1",
    locale: "zh-CN",
    kind: "draft_saved",
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "draft_saved");

  unsubGood();
  unsubBad();
  channel.emit({
    projectId: "proj-1",
    documentId: "doc-1",
    kind: "approved",
  });
  assert.equal(seen.length, 1);
});

test("AutosaveScheduler debounces rapid edits, supports cancel and flushNow with fake timers", () => {
  const scheduled = new Map<number, () => void>();
  let nextId = 1;
  let flushes = 0;

  const scheduler = new AutosaveScheduler(
    () => {
      flushes += 1;
    },
    {
      delayMs: 1200,
      setTimer: (fn) => {
        const id = nextId++;
        scheduled.set(id, fn);
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (id) => {
        scheduled.delete(id as unknown as number);
      },
    },
  );

  scheduler.schedule();
  scheduler.schedule();
  scheduler.schedule();
  assert.equal(scheduled.size, 1);
  assert.equal(scheduler.pending, true);

  const [onlyTimerId] = [...scheduled.keys()];
  const fn = scheduled.get(onlyTimerId);
  scheduled.delete(onlyTimerId);
  fn?.();
  assert.equal(flushes, 1);
  assert.equal(scheduler.pending, false);

  scheduler.schedule();
  scheduler.cancel();
  assert.equal(scheduler.pending, false);
  assert.equal(scheduled.size, 0);

  scheduler.schedule();
  scheduler.flushNow();
  assert.equal(flushes, 2);
  assert.equal(scheduler.pending, false);
});

test("Shared review selectors handle draft/revision targets, missing fallbacks, and switching", () => {
  const revisions = [{ revision: 3 }, { revision: 1 }, { revision: 2 }];

  const draftInit = computeInitialReviewSelection(revisions, {
    targetKind: "draft",
    approvedRevision: 2,
  });
  assert.equal(draftInit.state.targetKind, "draft");
  assert.equal(draftInit.state.targetRev, null);
  assert.equal(draftInit.state.baseRev?.revision, 2);

  const missingInit = computeInitialReviewSelection(revisions, {
    targetKind: "revision",
    revisionNumber: 99,
    baseRevisionNumber: 88,
    approvedRevision: 2,
    preferredTargetRevision: 3,
  });
  assert.equal(missingInit.missingTargetNum, 99);
  assert.equal(missingInit.missingBaseNum, 88);
  assert.equal(missingInit.state.targetRev, null);
  assert.equal(missingInit.state.baseRev, null);

  const preferredInit = computeInitialReviewSelection(revisions, {
    targetKind: "revision",
    approvedRevision: 2,
    preferredTargetRevision: 3,
  });
  assert.equal(preferredInit.missingTargetNum, null);
  assert.equal(preferredInit.state.targetRev?.revision, 3);
  assert.equal(preferredInit.state.baseRev?.revision, 2);

  const toDraft = selectReviewTarget(
    preferredInit.state,
    revisions,
    "__draft__",
    2,
  );
  assert.equal(toDraft.targetKind, "draft");
  assert.equal(toDraft.targetRev, null);
  assert.equal(toDraft.baseRev?.revision, 2);

  const toRev2 = selectReviewTarget(toDraft, revisions, "2", 2);
  assert.equal(toRev2.targetKind, "revision");
  assert.equal(toRev2.targetRev?.revision, 2);
  assert.equal(toRev2.baseRev?.revision, 1);

  const initialBase = selectReviewBase(toRev2, revisions, "__initial__");
  assert.equal(initialBase.baseRev, null);
});

test("EditorSession emits mutations for saves/reviews/archives/restores/syncExternalDocument and isolates updateDocumentSnapshot", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);

  const localEvents: string[] = [];
  const globalEvents: string[] = [];
  const unsubLocal = session.subscribeMutation((ev) =>
    localEvents.push(ev.kind),
  );
  const unsubGlobal = subscribeDocumentMutations((ev) => {
    if (ev.documentId === "doc-1") globalEvents.push(ev.kind);
  });

  try {
    // updateDocumentSnapshot updates silently without mutation events
    session.updateDocumentSnapshot(
      { ...session.snapshot.document, slug: "updated-slug" },
      '"doc-etag-x"',
    );
    assert.equal(session.snapshot.document.slug, "updated-slug");
    assert.equal(localEvents.length, 0);

    // syncExternalDocument emits variant_changed
    session.syncExternalDocument(session.snapshot.document, '"doc-etag-y"');
    assert.deepEqual(localEvents, ["variant_changed"]);
    assert.deepEqual(globalEvents, ["variant_changed"]);

    // change + save emits draft_saved, and discardWorkingChanges clears state
    const doc = session.content();
    session.change("深模块测试草稿", doc);
    assert.equal(session.dirty, true);
    await session.save();
    assert.ok(localEvents.includes("draft_saved"));

    session.change("待丢弃标题", doc);
    assert.equal(session.dirty, true);
    session.discardWorkingChanges();
    assert.equal(session.dirty, false);
    assert.equal(session.conflict, false);
    assert.equal(session.blocked, false);

    // approve emits approved
    await session.approve("LGTM");
    assert.ok(localEvents.includes("approved"));

    // restoreFromRevision emits restored_from_revision
    const revToRestore = await service.getRevision(
      "doc-1",
      "zh-CN",
      session.approvedRevision ?? 23,
    );
    assert(revToRestore);
    await session.restoreFromRevision(revToRestore);
    assert.ok(localEvents.includes("restored_from_revision"));

    // retrySubmit / returnReview / retryArchive propagate mutation events when complete
    const draftSvc = new FixtureEditorService();
    const draftSnap = await draftSvc.load("doc-1", "zh-CN");
    const submitSession = new EditorSession(draftSvc, draftSnap);
    const submitEvents: string[] = [];
    const unsubSubmit = submitSession.subscribeMutation((ev) =>
      submitEvents.push(ev.kind),
    );
    try {
      let failSubmitOnce = true;
      let failArchiveOnce = true;
      const origDecide = draftSvc.decide.bind(draftSvc);
      draftSvc.decide = async (docId, loc, input, etag, key) => {
        if (input.action === "submit" && failSubmitOnce) {
          failSubmitOnce = false;
          throw Object.assign(new Error("transient submit failure"), {
            status: 500,
          });
        }
        if (input.action === "archive" && failArchiveOnce) {
          failArchiveOnce = false;
          throw Object.assign(new Error("transient archive failure"), {
            status: 500,
          });
        }
        return origDecide(docId, loc, input, etag, key);
      };
      await assert.rejects(
        () => submitSession.submit(),
        /transient submit failure/,
      );
      assert.equal(submitSession.pendingSubmission, true);
      await submitSession.retrySubmit();
      assert.equal(submitSession.pendingSubmission, false);
      assert.ok(submitEvents.includes("submitted"));

      const reviewSvc = new FixtureEditorService("review");
      const reviewSnap = await reviewSvc.load("doc-1", "zh-CN");
      const returnSession = new EditorSession(reviewSvc, reviewSnap);
      const returnEvents: string[] = [];
      const unsubReturn = returnSession.subscribeMutation((ev) =>
        returnEvents.push(ev.kind),
      );
      try {
        await returnSession.returnReview("退回补充细节");
        assert.ok(returnEvents.includes("returned"));
      } finally {
        unsubReturn();
      }

      await assert.rejects(
        () => submitSession.archive(),
        /transient archive failure/,
      );
      assert.equal(submitSession.pendingArchive, true);
      await submitSession.retryArchive();
      assert.equal(submitSession.pendingArchive, false);
      assert.ok(submitEvents.includes("archived"));
    } finally {
      unsubSubmit();
    }
  } finally {
    unsubLocal();
    unsubGlobal();
  }
});

test("FaqEditorSession manages load/save, 412 conflict overwrite, generation race, 2-step submit idempotency, review, categories, variants, and restore", async () => {
  const baseService = new FixtureFaqService();
  const trash = new FixtureTrashService();

  // Wrap service to inject 412 conflict once & one submit failure to test idempotency
  const freezeKeys: string[] = [];
  const submitKeys: string[] = [];
  let failSaveWith412 = false;
  let failSubmitStepOnce = false;

  const origSave = baseService.saveFaqWorkingCopy.bind(baseService);
  const origFreeze = baseService.createFaqRevision.bind(baseService);
  const origEditorialAction =
    baseService.applyFaqEditorialAction.bind(baseService);

  baseService.saveFaqWorkingCopy = async (faqId, locale, input, etag) => {
    if (failSaveWith412) {
      failSaveWith412 = false;
      const latest = await baseService.getFaqWorkingCopy(faqId, locale);
      throw Object.assign(new Error("412 precondition failed"), {
        status: 412,
        body: {
          code: "precondition_failed",
          message: "etag mismatch",
          conflict: {
            comparable: true,
            expectedApprovedRevision: input.expectedApprovedRevision,
            latestWorkingCopy: latest.value,
            latestETag: latest.etag,
          },
        },
      });
    }
    return origSave(faqId, locale, input, etag);
  };

  baseService.createFaqRevision = async (faqId, locale, input, key) => {
    if (key) freezeKeys.push(key);
    return origFreeze(faqId, locale, input, key);
  };

  baseService.applyFaqEditorialAction = async (
    faqId,
    locale,
    action,
    etag,
    key,
  ) => {
    if (action.action === "submit" && key) {
      submitKeys.push(key);
      if (failSubmitStepOnce) {
        failSubmitStepOnce = false;
        throw Object.assign(new Error("temporary submit outage"), {
          status: 503,
        });
      }
    }
    return origEditorialAction(faqId, locale, action, etag, key);
  };

  const session = new FaqEditorSession({
    projectId: "project-airplm",
    faqId: "faq-sso-config",
    initialLocale: "zh-CN",
    defaultLocale: "zh-CN",
    service: baseService,
    projectRole: "administrator",
  });

  await session.load();
  assert.equal(session.loading, false);
  assert.equal(session.locale, "zh-CN");
  assert.ok(session.faq?.locales.includes("en-US"));

  // Normal edit + save
  session.changeQuestion("如何配置企业 SSO 登录（已更新）？");
  session.changeAudience("all");
  assert.equal(session.dirty, true);
  const saved = await session.save();
  assert.ok(saved);
  assert.equal(session.dirty, false);

  // Concurrent edit while save in flight keeps dirty = true (generation guard)
  let releaseSave!: () => void;
  const currentSave = baseService.saveFaqWorkingCopy;
  baseService.saveFaqWorkingCopy = async (faqId, locale, input, etag) => {
    baseService.saveFaqWorkingCopy = currentSave;
    await new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    return currentSave(faqId, locale, input, etag);
  };
  session.changeQuestion("保存中问题 v1");
  const savePromise = session.save();
  session.changeQuestion("保存完成前继续输入 v2");
  releaseSave();
  await savePromise;
  assert.equal(session.dirty, true);
  assert.equal(session.question, "保存完成前继续输入 v2");
  await session.save();
  assert.equal(session.dirty, false);

  // 412 conflict + sameBasis overwrite
  failSaveWith412 = true;
  session.changeQuestion("本地冲突保留问题");
  const conflictedSave = await session.save();
  assert.equal(conflictedSave, null);
  assert.equal(session.saveState, "conflict");
  assert.ok(session.conflict);
  assert.equal(session.sameBasis, true);
  const overwriteRes = await session.saveConflictOverwrite();
  assert.equal(overwriteRes.ok, true);
  assert.equal(session.dirty, false);

  // Two-step submit idempotency across retry
  failSubmitStepOnce = true;
  session.changeQuestion("等待提审的 FAQ 问题");
  const firstAttempt = await session.submitForReview();
  assert.equal(firstAttempt, false);
  const secondAttempt = await session.submitForReview();
  assert.equal(secondAttempt, true);
  assert.equal(freezeKeys.length, 1);
  assert.equal(submitKeys.length, 2);
  assert.equal(submitKeys[0], submitKeys[1]);
  assert.equal(session.editorialState, "in_review");

  // Open review -> return (requires nonblank comment) -> resubmit -> approve
  session.openReview({ targetKind: "revision", initialView: "diff" });
  session.setReviewComment("");
  assert.equal(await session.returnReview(), false);
  session.setReviewComment("请补充步骤说明");
  assert.equal(await session.returnReview(), true);
  assert.equal(session.consumeReviewMutated(), true);
  assert.equal(session.consumeReviewMutated(), false);

  await session.load();
  assert.equal(await session.submitForReview(), true);
  session.openReview({ targetKind: "revision", initialView: "diff" });
  session.setReviewComment("复核通过");
  assert.equal(await session.approveReview(), true);

  // Category & revision restore
  await session.refreshCategories();
  if (session.categoriesNotAssigned[0]) {
    await session.toggleCategory(session.categoriesNotAssigned[0].categoryId);
  }
  const revToRestore = session.sortedRevisionsAsc[0];
  assert(revToRestore);
  const restored = await session.restoreFromRevision(revToRestore);
  assert.equal(restored.ok, true);

  // Delete, restore & purge variant using explicit TrashService stub
  trash.deleteFaqVariant = async (_faqId, loc) => ({
    etag: '"faq-etag-var-del"',
    value: {
      ...structuredClone(session.faq!),
      locales: session.faq!.locales.filter((l) => l !== loc),
    },
  });
  trash.restoreFaqVariant = async (_faqId, loc) => ({
    etag: '"faq-etag-var-res"',
    value: {
      ...structuredClone(session.faq!),
      locales: [...new Set([...session.faq!.locales, loc])],
    },
  });
  trash.purgeFaqVariant = async () => {};

  const delRes = await session.deleteVariant(trash, "en-US");
  assert.equal(delRes.fallbackLocale, null);
  assert.ok(!session.faq!.locales.includes("en-US"));
  await session.restoreVariant(trash, "en-US");
  assert.ok(session.faq!.locales.includes("en-US"));
  await session.purgeVariant(trash, "en-US");

  // Archive active FAQ
  await session.load();
  assert.equal(await session.archive(), true);
  assert.equal(session.writable, false);
});

test("SnippetEditorSession handles 404 fallback, retiredAsset unlock, 412 conflict overwrite, submit idempotency, approve_only, archive, and restore", async () => {
  const fixture = new FixtureSnippetService();
  const freezeKeys: string[] = [];
  let failOnceWithRetiredAsset = false;
  let failSaveWith412 = false;
  let failFreezeOnce = false;

  const origSave = fixture.saveSnippetDraft.bind(fixture);
  const origFreeze = fixture.createSnippetRevision.bind(fixture);

  const service: SnippetService = Object.assign(fixture, {
    saveSnippetDraft: async (
      snippetId: string,
      locale: string,
      input: Parameters<SnippetService["saveSnippetDraft"]>[2],
      etag: string,
    ) => {
      if (failOnceWithRetiredAsset) {
        failOnceWithRetiredAsset = false;
        throw Object.assign(new Error("asset retired"), {
          status: 422,
          body: { errors: [{ code: "asset_unavailable", message: "retired" }] },
        });
      }
      if (failSaveWith412) {
        failSaveWith412 = false;
        throw Object.assign(new Error("412 mismatch"), { status: 412 });
      }
      return origSave(snippetId, locale, input, etag);
    },
    createSnippetRevision: async (
      snippetId: string,
      locale: string,
      input: Parameters<SnippetService["createSnippetRevision"]>[2],
      key?: string,
    ) => {
      if (key) freezeKeys.push(key);
      if (failFreezeOnce) {
        failFreezeOnce = false;
        throw Object.assign(new Error("transient freeze error"), {
          status: 503,
        });
      }
      return origFreeze(snippetId, locale, input);
    },
  });

  // Request missing initialLocale triggers clean fallback to existing locale
  const session = new SnippetEditorSession({
    projectId: "project-airplm",
    snippetId: "snp-security-disclaimer",
    initialLocale: "ja-JP",
    defaultLocale: "zh-CN",
    service,
  });
  await session.load();
  assert.equal(session.loading, false);
  assert.equal(session.error, "");
  assert.equal(session.locale, "zh-CN");
  assert.ok(session.draft);

  // retiredAsset locks state and clears once edited with distinct body
  failOnceWithRetiredAsset = true;
  const mutatedBody = structuredClone(session.draft!.body);
  mutatedBody.content.push({
    type: "paragraph",
    id: "snp-test-p1",
    content: [{ type: "text", text: "包含已失效资产引用的段落" }],
  });
  session.changeBody(mutatedBody, "");
  assert.equal(await session.save(), null);
  assert.equal(session.retiredAsset, true);

  const unlockedBody = structuredClone(mutatedBody);
  unlockedBody.content.push({
    type: "paragraph",
    id: "snp-test-p2",
    content: [{ type: "text", text: "移除失效资产并继续编辑" }],
  });
  session.changeBody(unlockedBody, "");
  assert.equal(session.retiredAsset, false);

  // 412 conflict -> loadConflictComparison -> saveConflictOverwrite
  failSaveWith412 = true;
  assert.equal(await session.save(), null);
  assert.equal(session.saveState, "conflict");
  await session.loadConflictComparison();
  assert.equal(session.sameBasis, true);
  const overwrite = await session.saveConflictOverwrite();
  assert.equal(overwrite.ok, true);
  assert.equal(session.dirty, false);

  // submitForReview idempotency across retry
  failFreezeOnce = true;
  assert.equal(await session.submitForReview(), false);
  assert.equal(await session.submitForReview(), true);
  assert.equal(freezeKeys.length, 2);
  assert.equal(freezeKeys[0], freezeKeys[1]);

  // openReview -> approve_only
  session.openReview({ targetKind: "revision", initialView: "diff" });
  assert.equal(session.canApproveReview, true);
  assert.equal(await session.approveReview(), true);

  // restoreFromRevision
  await session.load();
  const rev1 = session.sortedRevisionsAsc[0];
  assert(rev1);
  const restored = await session.restoreFromRevision(rev1);
  assert.equal(restored.ok, true);

  // archive returns boolean true and freezes writability
  assert.equal(await session.archive(), true);
  assert.equal(session.writable, false);
});
