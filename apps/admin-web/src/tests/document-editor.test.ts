import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import {
  HttpEditorService,
  EditorError,
  MissingLocaleVariantError,
  type SaveDraft,
} from "../services/editorService.ts";

test("Editor: archive waits for latest edits made during an earlier pending save", async () => {
  const { service, session: s } = await fixture();
  const save = service.save.bind(service);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  service.save = async (...args) => {
    await gate;
    return save(...args);
  };
  s.change("Earlier save", s.content());
  const pendingSave = s.save();
  assert.equal(s.savingDraft, true);
  s.change("Latest input before archive", s.content());
  const archive = s.archive();
  release();
  await pendingSave;
  await archive;
  assert.equal(
    service.snapshot?.draft.value.title,
    "Latest input before archive",
  );
  assert.equal(s.dirty, false);
  assert.equal(s.savingDraft, false);
  assert.equal(s.writable, false);
  assert.equal(service.revisions.length, 0);
});

async function fixture(scenario = "", context?: string) {
  const service = new FixtureEditorService(scenario);
  return {
    service,
    session: new EditorSession(
      service,
      await service.load("doc-1", "zh-CN"),
      context,
    ),
  };
}
test("Editor: document snapshot carries unified tree ancestry without legacy collection contexts", async () => {
  const { service, session: s } = await fixture();
  assert.equal(s.snapshot.document.documentId, "doc-1");
  assert.equal(s.snapshot.document.parentNodeId, "f_identity_perms");
  assert.ok(Array.isArray(s.snapshot.document.ancestorPath));
  assert.equal(service.revisions.length, 0);
});
test("Editor: Adapter round trip rejects unsafe nodes before replacing the draft", async () => {
  const { session: s } = await fixture();
  const content = s.content();
  s.change("编辑标题", content);
  assert.deepEqual(s.exportDraft(), s.snapshot.draft.value.body);
  assert.throws(() =>
    s.change("x", {
      type: "doc",
      content: [{ type: "html", attrs: { html: "<script>" } }],
    }),
  );
  assert.equal(s.draft.title, "编辑标题");
  assert.equal(s.blocked, true);
});
test("Editor: serialized saves retain edits typed while a request is pending and use the new ETag", async () => {
  const { service, session: s } = await fixture();
  const original = service.save.bind(service);
  let resolve!: () => void;
  const gate = new Promise<void>((r) => {
    resolve = r;
  });
  let calls = 0;
  service.save = async (...args) => {
    calls++;
    await gate;
    return original(...args);
  };
  s.change("first", s.content());
  const one = s.save();
  assert.strictEqual(one, s.save());
  s.change("second", s.content());
  resolve();
  await one;
  assert.equal(calls, 1);
  assert.equal(s.dirty, true);
  assert.equal(s.draft.title, "second");
  await s.save();
  assert.equal(service.snapshot?.draft.value.title, "second");
  assert.equal(s.dirty, false);
  assert.equal(service.revisions.length, 0);
});
test("Editor: conflict preserves local content and concurrency basis, blocks repeated autosave", async () => {
  const { service, session: s } = await fixture("conflict");
  const etag = s.snapshot.draft.etag;
  s.change("local", s.content());
  await assert.rejects(
    s.save(),
    (e: unknown) => e instanceof EditorError && e.status === 412,
  );
  assert.equal(s.draft.title, "local");
  assert.equal(s.dirty, true);
  assert.equal(s.snapshot.draft.etag, etag);
  await assert.rejects(s.save());
  assert.equal(service.snapshot?.draft.value.title, "用户与角色权限配置指南");
});
test("Editor: submit saves first, freezes exact content and posts only that Revision", async () => {
  const { service, session: s } = await fixture();
  s.change("submission", s.content());
  await s.submit();
  assert.equal(service.revisions.length, 1);
  assert.equal(service.revisions[0].title, "submission");
  assert.equal(
    service.revisions[0].sourceWorkingCopyVersion,
    s.snapshot.draft.value.workingCopyVersion,
  );
  assert.equal(
    s.snapshot.editorial.value.reviewRevision,
    service.revisions[0].revision,
  );
  s.change("later draft", s.content());
  await s.save();
  assert.equal(service.revisions[0].title, "submission");
  assert.equal(service.revisions.length, 1);
});
test("Editor: uncertain submit retries the same immutable target and idempotency key", async () => {
  const { service, session: s } = await fixture();
  const original = service.decide.bind(service);
  let calls = 0;
  const keys: string[] = [];
  service.decide = async (...args) => {
    keys.push(args[4]);
    if (++calls === 1) throw new Error("connection lost");
    return original(...args);
  };
  await assert.rejects(s.submit());
  assert.equal(service.revisions.length, 1);
  assert.equal(s.pendingSubmission, true);
  s.change("ignored while target unresolved", s.content());
  assert.notEqual(s.draft.title, "ignored while target unresolved");
  await s.retrySubmit();
  assert.equal(service.revisions.length, 1);
  assert.equal(keys[0], keys[1]);
  assert.equal(s.pendingSubmission, false);
});
test("Editor: archive and viewer are read-only, and archive action freezes further writes", async () => {
  for (const scenario of ["archived", "viewer"]) {
    const { service, session: s } = await fixture(scenario);
    s.change("cannot edit", s.content());
    await s.submit();
    assert.equal(s.dirty, false);
    assert.equal(service.revisions.length, 0);
    assert.equal(s.writable, false);
  }
  const { session: s } = await fixture();
  await s.archive();
  assert.equal(s.writable, false);
  assert.equal(s.snapshot.editorial.value.editorialState, "archived");
});
test("Editor: HTTP adapter uses formal paths, explicit approval basis, separate ETags and idempotency", async () => {
  const { service } = await fixture();
  const snapshot = service.snapshot!;
  const requests: { path: string; init: RequestInit }[] = [];
  const transport: typeof fetch = async (input, init = {}) => {
    const path = String(input);
    requests.push({ path, init });
    let value: unknown = snapshot.document;
    if (path.includes("/governance")) value = snapshot.governance.value;
    else if (path.includes("/draft")) value = snapshot.draft.value;
    else if (path.includes("/editorial")) value = snapshot.editorial.value;
    else if (path.includes("/permissions"))
      value = { actions: ["edit", "submit_review"] };
    else if (path.includes("/spaces/"))
      value = { name: "Space", lifecycle: "archived" };
    else if (path.includes("/projects/")) value = { lifecycle: "active" };
    else if (path.includes("/revisions")) value = { revision: 18 };
    return new Response(JSON.stringify(value), {
      headers: { ETag: '"server-token"' },
    });
  };
  const api = new HttpEditorService(
    "https://core.invalid",
    "test-token",
    transport,
  );
  const loaded = await api.load("doc-1", "zh-CN", "project-airplm");
  assert.equal(loaded.frozen, true);
  const input: SaveDraft = {
    expectedApprovedRevision: 17,
    title: "Title",
    audience: "Customer",
    body: snapshot.draft.value.body,
  };
  await api.save("doc-1", "zh-CN", input, '"wc-token"');
  await api.freeze(
    "doc-1",
    "zh-CN",
    { expectedWorkingCopyVersion: "wc-token", expectedApprovedRevision: 17 },
    "revision-key",
  );
  await api.decide(
    "doc-1",
    "zh-CN",
    { action: "submit", revision: 18, expectedApprovedRevision: 17 },
    '"editorial-token"',
    "submit-key",
  );
  const writes = requests.filter((r) => r.init.method);
  assert.equal(
    writes[0].path,
    "https://core.invalid/documents/doc-1/draft?locale=zh-CN",
  );
  assert.equal(
    new Headers(writes[0].init.headers).get("If-Match"),
    '"wc-token"',
  );
  assert.deepEqual(JSON.parse(writes[0].init.body as string), input);
  assert.equal(
    new Headers(writes[1].init.headers).get("Idempotency-Key"),
    "revision-key",
  );
  assert.equal(
    new Headers(writes[2].init.headers).get("If-Match"),
    '"editorial-token"',
  );
  assert.equal(
    new Headers(writes[2].init.headers).get("Authorization"),
    "Bearer test-token",
  );
  await assert.rejects(
    api.load("doc-1", "zh-CN", "another-project"),
    (e: unknown) => e instanceof EditorError && e.status === 404,
  );
});
test("Editor: HTTP errors do not fall back to fixture and missing strong ETag fails closed", async () => {
  const api = new HttpEditorService(
    "/api",
    "",
    async () => new Response("{}", { status: 401 }),
  );
  await assert.rejects(
    api.load("x", "zh-CN"),
    (e: unknown) => e instanceof EditorError && e.status === 401,
  );
  const { service } = await fixture();
  const api2 = new HttpEditorService(
    "/api",
    "",
    async () => new Response(JSON.stringify(service.snapshot!.document)),
  );
  await assert.rejects(api2.load("x", "zh-CN"), /ETag/);
});

test("Editor: Audience updates among 5 valid values, dirty flag, and invalid audience rejection", async () => {
  const { service, session: s } = await fixture();
  const validAudiences = [
    "Public",
    "Customer",
    "Partner",
    "Internal",
    "Private",
  ] as const;

  const persistedAudience = s.draft.audience;
  for (const aud of validAudiences) {
    s.setAudience(aud);
    assert.equal(s.draft.audience, aud);
    assert.equal(s.dirty, aud !== persistedAudience);
  }

  // Invalid audiences must be rejected and throw
  assert.throws(() => s.setAudience("Developer" as any), /非法受众类型/);
  assert.throws(() => s.setAudience("Admin" as any), /非法受众类型/);

  // Valid change saves to service
  s.setAudience("Internal");
  await s.save();
  assert.equal(service.snapshot?.draft.value.audience, "Internal");
  assert.equal(s.dirty, false);
});

test("Editor: add locale variant & duplicate document work on formal ADR-056 semantics", async () => {
  const { service } = await fixture();

  // Missing locale raises MissingLocaleVariantError with document context
  await assert.rejects(
    () => service.load("doc-1", "ja-JP"),
    (err: unknown) =>
      err instanceof MissingLocaleVariantError &&
      err.requestedLocale === "ja-JP",
  );

  // Adding a new locale variant shares the same documentId and starts in draft
  const updated = await service.createVariant(
    "doc-1",
    {
      locale: "ja-JP",
      copyFromLocale: "zh-CN",
      copyBasis: "working_copy",
      title: "ユーザーとロール権限設定ガイド",
    },
    "var-key-1",
  );
  assert.equal(updated.value.documentId, "doc-1");
  assert.ok(updated.value.variants.some((v) => v.locale === "ja-JP"));
  const jaSnap = await service.load("doc-1", "ja-JP");
  assert.equal(jaSnap.draft.value.title, "ユーザーとロール権限設定ガイド");
  assert.equal(jaSnap.editorial.value.editorialState, "draft");

  // Duplicate existing locale throws 409 VARIANT_ALREADY_EXISTS
  await assert.rejects(
    () =>
      service.createVariant(
        "doc-1",
        { locale: "ja-JP", title: "Dup" },
        "var-key-2",
      ),
    (err: unknown) =>
      err instanceof EditorError &&
      err.status === 409 &&
      err.code === "VARIANT_ALREADY_EXISTS",
  );

  // Duplicating a document produces a distinct documentId in draft state
  const dup = await service.duplicateDocument(
    "doc-1",
    {
      targetSpaceId: "space-user-guide",
      parentNodeId: null,
      title: "复制指南",
      localeMode: "all",
    },
    "dup-key-1",
  );
  assert.notEqual(dup.value.documentId, "doc-1");
  assert.ok(dup.value.variants.every((v) => v.editorialState === "draft"));
});

test("Editor: Multiple Locale variants maintain single document identity across locales", async () => {
  const service = new FixtureEditorService();
  const zhSnapshot = await service.load("doc-3", "zh-CN");
  const enSnapshot = await service.load("doc-3", "en-US");

  // Single Document Identity across locales
  assert.equal(zhSnapshot.document.documentId, "doc-3");
  assert.equal(enSnapshot.document.documentId, "doc-3");
  assert.equal(zhSnapshot.document.spaceId, enSnapshot.document.spaceId);

  // Different draft content
  assert.equal(zhSnapshot.draft.value.locale, "zh-CN");
  assert.equal(enSnapshot.draft.value.locale, "en-US");
  assert.notEqual(zhSnapshot.draft.value.title, enSnapshot.draft.value.title);

  // Variants list on Document identity
  assert.equal(zhSnapshot.document.variants.length, 2);
  assert.deepEqual(zhSnapshot.document.variants.map((v) => v.locale).sort(), [
    "en-US",
    "zh-CN",
  ]);
});

test("Editor: References in document handle Image AltText semantics and Snippet exact approved revision", async () => {
  const { session: s } = await fixture();
  const content = s.exportDraft();

  // Find image and snippet nodes in fixture
  const imageNode = content.content.find((n: any) => n.type === "image");
  const snippetNode = content.content.find((n: any) => n.type === "snippetRef");

  assert(imageNode, "image node must exist in fixture body");
  assert.equal(imageNode.attrs?.assetId, "ast-arch-diagram");
  assert.equal(imageNode.attrs?.altText, "AirPLM 权限架构示意图");

  assert(snippetNode, "snippetRef node must exist in fixture body");
  assert.equal(snippetNode.attrs?.snippetId, "snp-security-disclaimer");
  assert.equal(snippetNode.attrs?.revision, 3);
  assert(
    Number.isInteger(snippetNode.attrs?.revision) &&
      snippetNode.attrs?.revision >= 1,
  );

  // Deep verification of AltText semantics: override, decorative empty string "", and omitted
  const tiptapDoc = s.content() as any;
  const imageTiptap = tiptapDoc.content?.find((n: any) => n.type === "image");
  assert(imageTiptap);

  // 1. Explicit decorative empty string ""
  imageTiptap.attrs = { ...imageTiptap.attrs, altText: "" };
  s.change(s.draft.title, tiptapDoc);
  let updatedDraft = s.exportDraft() as any;
  let updatedImage = updatedDraft.content?.find((n: any) => n.type === "image");
  assert.equal(updatedImage?.attrs?.altText, "");

  // 2. Omitted (clearing altText so it inherits asset default)
  delete imageTiptap.attrs.altText;
  s.change(s.draft.title, tiptapDoc);
  updatedDraft = s.exportDraft() as any;
  updatedImage = updatedDraft.content?.find((n: any) => n.type === "image");
  assert.equal(updatedImage?.attrs?.altText, undefined);

  // 3. Custom text override
  imageTiptap.attrs.altText = "新覆盖描述";
  s.change(s.draft.title, tiptapDoc);
  updatedDraft = s.exportDraft() as any;
  updatedImage = updatedDraft.content?.find((n: any) => n.type === "image");
  assert.equal(updatedImage?.attrs?.altText, "新覆盖描述");

  // Snippet revision upgrade to a positive integer
  const snippetTiptap = tiptapDoc.content?.find(
    (n: any) => n.type === "snippetRef",
  );
  assert(snippetTiptap);
  snippetTiptap.attrs = { ...snippetTiptap.attrs, revision: 4 };
  s.change(s.draft.title, tiptapDoc);
  updatedDraft = s.exportDraft() as any;
  const updatedSnippet = updatedDraft.content?.find(
    (n: any) => n.type === "snippetRef",
  );
  assert.equal(updatedSnippet?.attrs?.revision, 4);

  // Invalid snippet revision (< 1) is rejected by KDoc validator
  snippetTiptap.attrs.revision = 0;
  assert.throws(() => s.change(s.draft.title, tiptapDoc), /内容不符合 KDoc/);
});

test("Editor: submitReady stays false when approved WorkingCopy has no changes, and flips true on edit", async () => {
  const { service, session: s } = await fixture();
  assert.equal(s.approvedRevision, 17);
  service.revisions.push({
    documentId: "doc-1",
    locale: "zh-CN",
    revision: 17,
    sourceWorkingCopyVersion: s.snapshot.draft.value.workingCopyVersion,
    title: s.draft.title,
    audience: s.draft.audience,
    body: structuredClone(s.draft.body),
  });
  const synced = new EditorSession(
    service,
    await service.load("doc-1", "zh-CN"),
  );
  assert.equal(synced.hasUnapprovedChanges, false);
  assert.equal(synced.submitReady, false);

  // Edit title -> submitReady flips true
  const originalTitle = synced.draft.title;
  synced.change("更新后的标题", synced.content());
  assert.equal(synced.hasUnapprovedChanges, true);
  assert.equal(synced.submitReady, true);

  // Revert back to exact approved title -> submitReady returns false
  synced.change(originalTitle, synced.content());
  assert.equal(synced.hasUnapprovedChanges, false);
  assert.equal(synced.submitReady, false);

  // Edit again and submit -> isInReview disables submitReady
  synced.change("新版本标题", synced.content());
  await synced.submit();
  assert.equal(synced.isInReview, true);
  assert.equal(synced.submitReady, false);

  // Unapproved draft (approvedRevision === null) must allow initial submission
  service.snapshot!.editorial.value.editorialState = "draft";
  service.snapshot!.editorial.value.approvedRevision = null;
  service.snapshot!.editorial.value.reviewRevision = null;
  service.snapshot!.draft.value.approvedRevision = null;
  const freshDraft = new EditorSession(
    service,
    await service.load("doc-1", "zh-CN"),
  );
  assert.equal(freshDraft.approvedRevision, null);
  assert.equal(freshDraft.hasUnapprovedChanges, true);
  assert.equal(freshDraft.submitReady, true);
});
