import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import {
  HttpEditorService,
  EditorError,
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
test("Editor: membership switches preserve draft object, content, identity and do no I/O", async () => {
  const { service, session: s } = await fixture();
  assert.equal(s.activeContext, "col-admin-guide");
  const draft = s.draft;
  service.load = async () => {
    throw new Error("unexpected load");
  };
  s.selectContext("col-security-compliance");
  assert.strictEqual(s.draft, draft);
  assert.equal(s.snapshot.document.documentId, "doc-1");
  assert.equal(service.revisions.length, 0);
  assert.throws(() => s.selectContext("other-space"));
  const explicit = await fixture("", "col-security-compliance");
  assert.equal(explicit.session.activeContext, "col-security-compliance");
  const snapshot = structuredClone(s.snapshot);
  snapshot.document.membership.primaryCollectionId = null;
  assert.equal(new EditorSession(service, snapshot).activeContext, null);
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
    if (path.includes("/draft")) value = snapshot.draft.value;
    else if (path.includes("/editorial")) value = snapshot.editorial.value;
    else if (path.includes("/permissions"))
      value = { actions: ["edit", "submit_review"] };
    else if (path.includes("/spaces/"))
      value = { name: "Space", lifecycle: "archived" };
    else if (path.includes("/projects/")) value = { lifecycle: "active" };
    else if (path.includes("/collections/")) value = { name: "Collection" };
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
    applicableProductVersionIds: [],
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
