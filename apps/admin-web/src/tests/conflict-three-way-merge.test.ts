import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { KDocDocument } from "@jacktea/kdoc-tiptap";
import {
  analyzeConflictBodyMerge,
  buildMergedKdocBody,
  countUnresolvedBodyDecisions,
  evaluateMetadataFields,
  formatAudienceLabel,
  isKdocDocument,
  type ConflictMetadataField,
} from "../editor/conflictMerge.ts";
import { EditorSession } from "../editor/editorSession.ts";
import { DraftRecoveryStore, recoveryScope } from "../editor/draftRecovery.ts";
import { FaqEditorSession } from "../editor/faqEditorSession.ts";
import { SnippetEditorSession } from "../editor/snippetEditorSession.ts";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { FixtureFaqService } from "../fixtures/services/faqServiceFixture.ts";
import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
import { EditorError, type SaveDraft } from "../services/editorService.ts";
import type { SnippetBody } from "../services/snippetService.ts";
import type { FaqAnswer } from "../services/faqService.ts";
import { hasUnresolvedImportImages } from "../components/transfer/importWizardModel.ts";
import { documentEditorSource } from "./documentEditorSource.ts";

const adminRoot = resolve(import.meta.dirname, "../..");

function para(id: string, text: string) {
  return {
    type: "paragraph" as const,
    id,
    content: [{ type: "text" as const, text }],
  };
}

function makeDoc(...blocks: ReturnType<typeof para>[]): KDocDocument {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: blocks,
  };
}

function asDocBody(doc: KDocDocument): SaveDraft["body"] {
  return doc as unknown as SaveDraft["body"];
}
function asSnippetBody(doc: KDocDocument): SnippetBody {
  return doc as unknown as SnippetBody;
}
function asFaqAnswer(doc: KDocDocument): FaqAnswer {
  return doc as unknown as FaqAnswer;
}

class MemoryStorage implements Storage {
  values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

test("conflictMerge: evaluateMetadataFields handles 3-way auto/converged/conflict and 2-way modes", () => {
  const fields: ConflictMetadataField[] = [
    {
      key: "unchanged",
      label: "不变项",
      baseValue: "a",
      localValue: "a",
      serverValue: "a",
    },
    {
      key: "converged",
      label: "收敛项",
      baseValue: "a",
      localValue: "b",
      serverValue: "b",
    },
    {
      key: "autoLocal",
      label: "仅本地改",
      baseValue: "a",
      localValue: "local-only",
      serverValue: "a",
    },
    {
      key: "autoServer",
      label: "仅服务器改",
      baseValue: "Public",
      localValue: "Public",
      serverValue: "Internal",
      formatValue: formatAudienceLabel,
    },
    {
      key: "conflict",
      label: "冲突标题",
      baseValue: "base-title",
      localValue: "local-title",
      serverValue: "server-title",
    },
  ];

  const pending = evaluateMetadataFields(fields, {}, true);
  assert.equal(pending.autoMergedCount, 3);
  assert.equal(pending.conflictCount, 1);
  assert.deepEqual(pending.unresolvedKeys, ["conflict"]);
  assert.equal(pending.resolved.autoLocal, "local-only");
  assert.equal(pending.resolved.autoServer, "Internal");
  assert.equal(pending.resolved.converged, "b");
  assert.equal(pending.hasVisibleChange, true);

  const pickBase = evaluateMetadataFields(fields, { conflict: "base" }, true);
  assert.deepEqual(pickBase.unresolvedKeys, []);
  assert.equal(pickBase.resolved.conflict, "base-title");

  const twoWayPending = evaluateMetadataFields(
    [
      { key: "title", label: "标题", localValue: "L", serverValue: "S" },
      {
        key: "audience",
        label: "受众",
        localValue: "Internal",
        serverValue: "Internal",
      },
    ],
    { title: "base" }, // "base" must be ignored in 2-way mode
    false,
  );
  assert.deepEqual(twoWayPending.unresolvedKeys, ["title"]);
  assert.equal(twoWayPending.resolved.audience, "Internal");

  const twoWayResolved = evaluateMetadataFields(
    [{ key: "title", label: "标题", localValue: "L", serverValue: "S" }],
    { title: "server" },
    false,
  );
  assert.deepEqual(twoWayResolved.unresolvedKeys, []);
  assert.equal(twoWayResolved.resolved.title, "S");
  assert.equal(formatAudienceLabel("Internal"), "Internal（仅内部）");
  assert.equal(isKdocDocument(makeDoc(para("b_1", "hi"))), true);
  assert.equal(isKdocDocument({ type: "doc", content: [] }), false);
});

test("conflictMerge: 3-way disjoint, converged, conflict resolution, and 2-way fallback produce valid KDoc V1", () => {
  // 1. Disjoint edits + converged edit -> 0 conflicts
  const base = makeDoc(
    para("b_1", "intro"),
    para("b_2", "keep-30"),
    para("b_3", "old-err"),
  );
  const local = makeDoc(
    para("b_1", "intro"),
    para("b_new", "local-note"),
    para("b_2", "keep-30"),
    para("b_3", "err-429"),
  );
  const server = makeDoc(
    para("b_1", "intro"),
    para("b_2", "keep-90"),
    para("b_3", "err-429"),
  );
  const clean = analyzeConflictBodyMerge({
    baseBody: base,
    localBody: local,
    serverBody: server,
  });
  assert.ok(clean);
  assert.equal(clean.mode, "three-way");
  assert.equal(clean.conflictAnchorIds.length, 0);
  assert.equal(countUnresolvedBodyDecisions(clean, {}, {}), 0);
  assert.ok(clean.convergedCount >= 1);

  const cleanMerged = buildMergedKdocBody({
    analysis: clean,
    baseBody: base,
    localBody: local,
    serverBody: server,
    threeWayDecisions: {},
    twoWayDecisions: {},
  });
  assert.equal(cleanMerged.ok, true);
  const cleanTexts = cleanMerged.document.content.map(
    (b) => (b.content?.[0] as { text?: string } | undefined)?.text,
  );
  assert.deepEqual(cleanTexts, ["intro", "local-note", "keep-90", "err-429"]);

  // 2. True conflict -> blocks until decided, supports current/incoming/base
  const cLocal = makeDoc(para("b_1", "local-edit"));
  const cServer = makeDoc(para("b_1", "server-edit"));
  const cBase = makeDoc(para("b_1", "base-text"));
  const conflict = analyzeConflictBodyMerge({
    baseBody: cBase,
    localBody: cLocal,
    serverBody: cServer,
  });
  assert.ok(conflict);
  assert.equal(conflict.conflictAnchorIds.length, 1);
  assert.equal(countUnresolvedBodyDecisions(conflict, {}, {}), 1);

  const unresolvedRes = buildMergedKdocBody({
    analysis: conflict,
    baseBody: cBase,
    localBody: cLocal,
    serverBody: cServer,
    threeWayDecisions: {},
    twoWayDecisions: {},
  });
  assert.equal(unresolvedRes.ok, false);

  const anchor = conflict.conflictAnchorIds[0];
  for (const [choice, expected] of [
    ["current", "local-edit"],
    ["incoming", "server-edit"],
    ["base", "base-text"],
  ] as const) {
    const res = buildMergedKdocBody({
      analysis: conflict,
      baseBody: cBase,
      localBody: cLocal,
      serverBody: cServer,
      threeWayDecisions: { [anchor]: choice },
      twoWayDecisions: {},
    });
    assert.equal(res.ok, true);
    const first = res.document.content[0]?.content?.[0] as
      { text?: string } | undefined;
    assert.equal(first?.text, expected);
  }

  // 3. Two-way fallback (no baseBody)
  const twoWay = analyzeConflictBodyMerge({
    baseBody: null,
    localBody: makeDoc(para("b_1", "import-a"), para("b_2", "same")),
    serverBody: makeDoc(para("b_1", "server-a"), para("b_2", "same")),
  });
  assert.ok(twoWay);
  assert.equal(twoWay.mode, "two-way");
  assert.equal(twoWay.changedAnchorIds.length, 1);
  assert.equal(countUnresolvedBodyDecisions(twoWay, {}, {}), 1);
  const twoWayRes = buildMergedKdocBody({
    analysis: twoWay,
    baseBody: null,
    localBody: makeDoc(para("b_1", "import-a"), para("b_2", "same")),
    serverBody: makeDoc(para("b_1", "server-a"), para("b_2", "same")),
    threeWayDecisions: {},
    twoWayDecisions: { [twoWay.changedAnchorIds[0]]: "left" },
  });
  assert.equal(twoWayRes.ok, true);
  assert.equal(
    (twoWayRes.document.content[0]?.content?.[0] as { text?: string })?.text,
    "import-a",
  );
});

test("EditorSession: applyMergedCompared, saveMergedCompared, restore fallback flag, basis guard, and adoptExternalMergedDraft", async () => {
  const service = new FixtureEditorService();
  const storage = new MemoryStorage();
  const snapshot = await service.load("doc-1", "zh-CN");
  const store = new DraftRecoveryStore(
    recoveryScope("/api/v1", snapshot),
    storage,
  );
  const session = new EditorSession(service, snapshot, null, store);
  assert.equal(session.hasRestoredLocalCache, false);

  // Edit locally, advance server version externally to simulate 412 conflict
  const localBody = makeDoc(para("b_local", "local paragraph"));
  session.change("本地标题", {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "b_local" },
        content: [{ type: "text", text: "local paragraph" }],
      },
    ],
  });
  const serverSave = await service.save(
    "doc-1",
    "zh-CN",
    {
      title: "服务器标题",
      audience: "Internal",
      body: asDocBody(makeDoc(para("b_server", "server paragraph"))),
      expectedApprovedRevision: snapshot.draft.value.approvedRevision,
    },
    snapshot.draft.etag,
  );
  await assert.rejects(() => session.save());
  assert.equal(session.conflict, true);

  await session.readComparison();
  assert.equal(session.comparable, true);

  // 1. Apply merged result into editor without immediate save
  const mergedDoc = asDocBody(
    makeDoc(
      para("b_local", "local paragraph"),
      para("b_server", "server paragraph"),
    ),
  );
  session.applyMergedCompared({
    title: "合并标题",
    audience: "Internal",
    body: mergedDoc,
  });
  assert.equal(session.conflict, false);
  assert.equal(session.dirty, true);
  assert.equal(session.draft.title, "合并标题");
  assert.equal(session.snapshot.draft.etag, serverSave.etag);

  // 2. Save merged result when server changes again -> preserves merged body
  await service.save(
    "doc-1",
    "zh-CN",
    {
      title: "服务器二次更新",
      audience: "Internal",
      body: asDocBody(makeDoc(para("b_server_2", "second update"))),
      expectedApprovedRevision: snapshot.draft.value.approvedRevision,
    },
    serverSave.etag,
  );
  await session.readComparison();
  const secondMerged = asDocBody(
    makeDoc(
      para("b_local", "local paragraph"),
      para("b_server_2", "second update"),
    ),
  );
  const origSave = service.save.bind(service);
  let failOnce = true;
  service.save = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new EditorError(412, {
        code: "CONFLICT",
        message: "etag mismatch",
      });
    }
    return origSave(...args);
  };
  await assert.rejects(() =>
    session.saveMergedCompared({
      title: "二次合并标题",
      audience: "Internal",
      body: secondMerged,
    }),
  );
  assert.equal(session.conflict, true);
  assert.equal(session.draft.title, "二次合并标题");
  assert.equal(session.draft.body.content.length, 2);

  // Retry succeeds cleanly and never creates a Revision
  service.save = origSave;
  await session.readComparison();
  await session.saveMergedCompared({
    title: "二次合并标题",
    audience: "Internal",
    body: secondMerged,
  });
  assert.equal(session.dirty, false);
  assert.equal(session.conflict, false);
  assert.equal(service.revisions.length, 0);

  // 3. No-op saveMergedCompared when merged equals server avoids redundant PUT
  let saveCalls = 0;
  service.save = async (...args) => {
    saveCalls += 1;
    return origSave(...args);
  };
  await session.readComparison();
  await session.saveMergedCompared({
    title: "二次合并标题",
    audience: "Internal",
    body: secondMerged,
  });
  assert.equal(saveCalls, 0);
  service.save = origSave;

  // 4. ADR-006 basis drift strictly rejects merge
  await session.readComparison();
  session.comparison!.draft.value.approvedRevision = 999;
  assert.equal(session.comparable, false);
  assert.throws(() =>
    session.applyMergedCompared({
      title: "非法",
      audience: "Internal",
      body: asDocBody(localBody),
    }),
  );

  // 5. adoptExternalMergedDraft adopts server baseline and marks dirty when changed
  const latest = await service.load("doc-1", "zh-CN");
  session.adoptExternalMergedDraft(
    {
      title: latest.draft.value.title,
      audience: latest.draft.value.audience,
      body: asDocBody(makeDoc(para("b_imp", "imported paragraph"))),
    },
    latest.draft.value,
    latest.draft.etag,
  );
  assert.equal(session.dirty, true);
  assert.equal(session.snapshot.draft.etag, latest.draft.etag);

  // 6. Local cache restore marks hasRestoredLocalCache = true (forces 2-way merge)
  const freshSnap = await service.load("doc-1", "zh-CN");
  const recStore = new DraftRecoveryStore(
    recoveryScope("/api/v1", freshSnap),
    new MemoryStorage(),
  );
  recStore.write(
    {
      title: "cached",
      audience: "Internal",
      body: asDocBody(makeDoc(para("b_cached", "cached text"))),
      expectedApprovedRevision: freshSnap.draft.value.approvedRevision,
    },
    freshSnap.draft.etag,
    1,
  );
  const recSession = new EditorSession(service, freshSnap, null, recStore);
  recSession.restore(recStore.list()[0]);
  assert.equal(recSession.hasRestoredLocalCache, true);
});

test("SnippetEditorSession & FaqEditorSession: 3-way merge apply, save, secondary conflict preservation, and guards", async () => {
  // Snippet session
  const snippetService = new FixtureSnippetService();
  const snpSession = new SnippetEditorSession({
    projectId: "project-airplm",
    snippetId: "snp-security-disclaimer",
    initialLocale: "zh-CN",
    defaultLocale: "zh-CN",
    service: snippetService,
  });
  await snpSession.load();
  const snpBase = structuredClone(snpSession.draft!);
  const snpServerBody = asSnippetBody(
    makeDoc(para("b_s1", "server disclaimer")),
  );
  const snpMergedBody = asSnippetBody(
    makeDoc(
      para("b_l1", "local disclaimer"),
      para("b_s1", "server disclaimer"),
    ),
  );
  const snpServerSaved = await snippetService.saveSnippetDraft(
    snpSession.snippetId,
    snpSession.locale,
    { body: snpServerBody, expectedApprovedRevision: snpBase.approvedRevision },
    snpSession.draftEtag,
  );
  snpSession.conflictServerDraft = snpServerSaved;
  snpSession.saveState = "conflict";

  assert.equal(snpSession.applyMergedConflict(snpMergedBody), true);
  assert.equal(snpSession.dirty, true);
  assert.equal(snpSession.draftEtag, snpServerSaved.etag);

  // Secondary 412 preserves merged body
  snpSession.conflictServerDraft = snpServerSaved;
  snpSession.saveState = "conflict";
  const origSnpSave = snippetService.saveSnippetDraft.bind(snippetService);
  snippetService.saveSnippetDraft = async () => {
    throw Object.assign(new Error("conflict"), { status: 412 });
  };
  const snpFail = await snpSession.saveConflictMerged(snpMergedBody);
  assert.equal(snpFail.ok, false);
  assert.equal(snpFail.conflicted, true);
  assert.equal(snpSession.body?.content.length, 2);

  // sameBasis === false rejects merge
  snpSession.conflictServerDraft = {
    value: { ...snpServerSaved.value, approvedRevision: 999 },
    etag: snpServerSaved.etag,
  };
  assert.equal(snpSession.applyMergedConflict(snpMergedBody), false);
  snippetService.saveSnippetDraft = origSnpSave;

  // FAQ session
  const faqService = new FixtureFaqService();
  const faqSession = new FaqEditorSession({
    projectId: "project-airplm",
    faqId: "faq-sso-config",
    initialLocale: "zh-CN",
    defaultLocale: "zh-CN",
    service: faqService,
    projectRole: "editor",
  });
  await faqSession.load();
  const faqBase = structuredClone(faqSession.draft!);
  const faqMergedAns = asFaqAnswer(
    makeDoc(para("b_f1", "local faq"), para("b_f2", "server faq")),
  );
  const faqServerSaved = await faqService.saveFaqWorkingCopy(
    faqSession.faqId,
    faqSession.locale,
    {
      expectedApprovedRevision: faqBase.approvedRevision,
      question: "服务器问题",
      audience: "Internal",
      answer: asFaqAnswer(makeDoc(para("b_f2", "server faq"))),
    },
    faqSession.draftEtag,
  );
  faqSession.conflict = {
    faqId: faqSession.faqId,
    locale: faqSession.locale,
    expectedApprovedRevision: faqBase.approvedRevision,
    latestWorkingCopy: faqServerSaved.value,
    latestETag: faqServerSaved.etag,
    approvedBase: null,
    comparable: true,
  };
  faqSession.saveState = "conflict";

  // Empty question rejected
  const emptyRes = await faqSession.saveConflictMerged({
    question: "   ",
    audience: "Internal",
    answer: faqMergedAns,
  });
  assert.equal(emptyRes.ok, false);

  // Apply into editor
  assert.equal(
    faqSession.applyMergedConflict({
      question: "合并问题",
      audience: "Internal",
      answer: faqMergedAns,
    }),
    true,
  );
  assert.equal(faqSession.question, "合并问题");
  assert.equal(faqSession.dirty, true);

  // Successful saveConflictMerged
  faqSession.conflict = {
    faqId: faqSession.faqId,
    locale: faqSession.locale,
    expectedApprovedRevision: faqBase.approvedRevision,
    latestWorkingCopy: faqServerSaved.value,
    latestETag: faqServerSaved.etag,
    approvedBase: null,
    comparable: true,
  };
  faqSession.saveState = "conflict";
  const okFaq = await faqSession.saveConflictMerged({
    question: "最终合并问题",
    audience: "Internal",
    answer: faqMergedAns,
  });
  assert.equal(okFaq.ok, true);
  assert.equal(faqSession.question, "最终合并问题");
  assert.equal(faqSession.dirty, false);

  // sameBasis === false rejects
  faqSession.conflict = {
    faqId: faqSession.faqId,
    locale: faqSession.locale,
    expectedApprovedRevision: faqBase.approvedRevision,
    latestWorkingCopy: { ...faqServerSaved.value, approvedRevision: 999 },
    latestETag: faqServerSaved.etag,
    approvedBase: null,
    comparable: false,
  };
  assert.equal(
    faqSession.applyMergedConflict({
      question: "禁止",
      audience: "Internal",
      answer: faqMergedAns,
    }),
    false,
  );
});

test("hasUnresolvedImportImages and all 4 conflict entry points wire 3-way/2-way merge cleanly", () => {
  assert.equal(hasUnresolvedImportImages([]), false);
  assert.equal(
    hasUnresolvedImportImages([
      {
        placeholderAssetId: "ph_1",
        resolvedAssetId: "asset_1",
        kind: "local",
      } as never,
    ]),
    false,
  );
  assert.equal(
    hasUnresolvedImportImages([
      {
        placeholderAssetId: "ph_2",
        resolvedAssetId: null,
        kind: "local",
      } as never,
    ]),
    true,
  );

  const conflictDialog = documentEditorSource(
    resolve(adminRoot, "src/components/editor/ContentConflictDialog.tsx"),
  );
  assert.match(conflictDialog, /threeWayDecisions/);
  assert.match(conflictDialog, /onSaveMerged/);
  assert.match(conflictDialog, /onApplyMergedToEditor/);
  assert.match(conflictDialog, /conflict-metadata-merge/);

  const draftCmp = documentEditorSource(
    resolve(adminRoot, "src/components/editor/DraftComparison.tsx"),
  );
  assert.match(draftCmp, /hasRestoredLocalCache/);
  assert.match(draftCmp, /onSaveMerged/);
  assert.match(draftCmp, /onApplyMergedToEditor/);

  const overlays = documentEditorSource(
    resolve(
      adminRoot,
      "src/components/editor/document-editor-parts/EditorOverlays.tsx",
    ),
  );
  assert.match(overlays, /saveMergedCompared/);
  assert.match(overlays, /applyMergedCompared/);
  assert.match(overlays, /adoptExternalMergedDraft/);

  const snippet = documentEditorSource(
    resolve(adminRoot, "src/components/snippets/SnippetEditorView.tsx"),
  );
  assert.match(snippet, /saveConflictMerged/);
  assert.match(snippet, /applyMergedConflict/);

  const faq = documentEditorSource(
    resolve(adminRoot, "src/components/faqs/FaqEditorView.tsx"),
  );
  assert.match(faq, /applyMergedConflictToEditor/);
  assert.match(faq, /saveMergedConflictNow/);

  const overwrite = documentEditorSource(
    resolve(adminRoot, "src/components/transfer/ImportOverwriteModal.tsx"),
  );
  assert.match(overwrite, /hasUnresolvedImportImages/);
  assert.match(overwrite, /canTwoWayMerge/);
  assert.match(overwrite, /onSaveMerged/);
});
