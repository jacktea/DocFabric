import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import {
  DraftRecoveryStore,
  recoveryScope,
  compareDrafts,
  lineDiff,
} from "../editor/draftRecovery.ts";
import { EditorError } from "../services/editorService.ts";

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
async function setup(storage = new MemoryStorage()) {
  const service = new FixtureEditorService();
  const snapshot = await service.load("doc-1", "zh-CN");
  const scope = recoveryScope("/api/v1", snapshot);
  const store = new DraftRecoveryStore(scope, storage);
  const session = new EditorSession(service, snapshot, null, store);
  return { storage, scope, store, session, service, snapshot };
}

test("Recovery: authorized reload prompts without replacing server draft; restore and explicit save clear only consumed records", async () => {
  const { storage, scope, session: original, service, store } = await setup();
  original.change("unsaved local", original.content());
  const record = store.list()[0];
  assert.equal(record.generation, 1);
  const nextStore = new DraftRecoveryStore(scope, storage);
  const next = new EditorSession(
    service,
    await service.load("doc-1", "zh-CN"),
    null,
    nextStore,
  );
  assert.equal(next.recoveryPending, true);
  assert.notEqual(next.draft.title, "unsaved local");
  next.change("must choose recovery first", next.content());
  assert.equal(next.dirty, false);
  next.restore(record);
  assert.equal(next.draft.title, "unsaved local");
  await assert.rejects(next.save());
  await assert.rejects(next.retrySave());
  await next.readComparison();
  assert.equal(next.comparable, true);
  await next.saveCompared();
  assert.equal(next.dirty, false);
  assert.equal(store.list().length, 0);
  assert.equal(service.revisions.length, 0);
});

test("Recovery: cache keys isolate source, organization, project, principal, document and locale; malformed data fails closed", async () => {
  const { storage, scope, snapshot, store, session } = await setup();
  session.change("secret local", session.content());
  const variations = [
    () => recoveryScope("other-api", snapshot),
    ...["organizationId", "principalId"].map((field) => () => {
      const s = structuredClone(snapshot);
      Object.assign(s.document.authorization, { [field]: "other" });
      return recoveryScope("/api/v1", s);
    }),
    ...["projectId", "documentId"].map((field) => () => {
      const s = structuredClone(snapshot);
      Object.assign(s.document, { [field]: "other" });
      return recoveryScope("/api/v1", s);
    }),
    () => {
      const s = structuredClone(snapshot);
      s.draft.value.locale = "en-US";
      return recoveryScope("/api/v1", s);
    },
  ];
  for (const scopeFor of variations)
    assert.equal(new DraftRecoveryStore(scopeFor(), storage).list().length, 0);
  storage.setItem(store.prefix + "corrupt", "{broken json");
  assert.equal(store.list().length, 1);
  assert.match(store.warning, /损坏/);
  const invalid = {
    ...store.list()[0],
    writer: "invalid",
    draft: { ...session.draft, body: { arbitrary: "html" } },
  };
  storage.setItem(store.prefix + "invalid", JSON.stringify(invalid));
  assert.equal(new DraftRecoveryStore(scope, storage).list().length, 1);
});

test("Recovery: independent tab generations survive another tab save/discard and stale removal", async () => {
  const { store, storage, scope, session } = await setup();
  const second = new DraftRecoveryStore(scope, storage);
  session.change("tab A", session.content());
  second.write(
    { ...session.draft, title: "tab B" },
    session.snapshot.draft.etag,
    3,
  );
  const old = second.list().find((r) => r.writer === second.writer)!;
  second.write(
    { ...session.draft, title: "tab B latest" },
    session.snapshot.draft.etag,
    4,
  );
  // P8-T019: writes are debounced; flush to make the newer generation visible.
  second.flush();
  store.remove(old);
  assert.equal(store.list().length, 2);
  await session.save();
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].draft.title, "tab B latest");
  session.discardLocalCache();
  assert.equal(store.list().length, 1);
});

test("Recovery: a write interleaved with consuming an old entry cannot erase the newer input", async () => {
  const { storage, scope, session: s, store } = await setup();
  s.change("old entry", s.content());
  const old = store.list()[0];
  const other = new DraftRecoveryStore(scope, storage);
  const remove = storage.removeItem.bind(storage);
  let interleaved = false;
  storage.removeItem = (key) => {
    if (!interleaved) {
      interleaved = true;
      s.change("new input during discard", s.content());
    }
    remove(key);
  };
  other.remove(old);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].draft.title, "new input during discard");
});

test("Recovery: quota or disabled storage keeps in-memory input and reports persistence failure", async () => {
  const storage = new MemoryStorage();
  storage.setItem = () => {
    throw new Error("quota");
  };
  const { session, store } = await setup(storage);
  session.change("quota input", session.content());
  assert.equal(session.draft.title, "quota input");
  // P8-T019: storage writes are debounced; flush before asserting the failure.
  store.flush();
  assert.match(session.cacheWarning, /写入失败/);
  assert.equal(store.list().length, 0);
  await session.save();
  assert.equal(session.dirty, false);
});

test("Recovery: confirmed discard retires persistence so late editor teardown cannot recreate the discarded cache", async () => {
  const { session: s, store } = await setup();
  s.change("discard this input", s.content());
  assert.equal(store.list().length, 1);
  s.discardLocalCache();
  // Tiptap may deliver a final update while the old workspace unmounts.
  s.change("late old workspace event", s.content());
  s.setOffline(true);
  assert.equal(store.list().length, 0);
});

test("Recovery: offline and reconnect require comparison; transient failure can retry original basis", async () => {
  const { session: s, service, store } = await setup();
  s.setOffline(true);
  s.change("offline edit", s.content());
  await assert.rejects(s.save());
  assert.equal(store.list()[0].draft.title, "offline edit");
  s.setOffline(false);
  await assert.rejects(s.save());
  await s.readComparison();
  await s.saveCompared();
  const save = service.save.bind(service);
  service.save = async () => {
    throw new TypeError("network lost");
  };
  s.change("network error", s.content());
  await assert.rejects(s.save());
  assert.equal(s.blocked, true);
  service.save = save;
  await s.retrySave();
  assert.equal(s.dirty, false);
});

test("Recovery: 409/412 cannot be bypassed by metadata changes or retry; changed approved basis prohibits comparison/save", async () => {
  for (const status of [409, 412]) {
    const { session: s, service } = await setup();
    const save = service.save.bind(service);
    service.save = async () => {
      throw new EditorError(status, null);
    };
    s.change("local retained", s.content());
    const etag = s.snapshot.draft.etag;
    await assert.rejects(s.save());
    s.setAudience("Internal");
    assert.equal(s.blocked, true);
    await assert.rejects(s.retrySave());
    service.save = save;
    service.snapshot!.draft.value.approvedRevision = 55;
    await s.readComparison();
    assert.equal(s.comparable, false);
    await assert.rejects(s.saveCompared());
    assert.equal(s.snapshot.draft.etag, etag);
    assert.equal(
      s.draft.expectedApprovedRevision,
      s.snapshot.draft.value.approvedRevision,
    );
    assert.equal(s.draft.title, "local retained");
  }
});

test("Recovery: old save acknowledgements retain newer input/cache generation then advance the ETag for next save", async () => {
  const { session: s, service, store } = await setup();
  const save = service.save.bind(service);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  service.save = async (...args) => {
    await gate;
    return save(...args);
  };
  s.change("in flight", s.content());
  const pending = s.save();
  s.change("latest body and title", s.content());
  const generation = store.list()[0].generation;
  release();
  await pending;
  const cached = store.list()[0];
  assert.equal(cached.generation, generation);
  assert.equal(cached.draft.title, "latest body and title");
  assert.equal(cached.etag, s.snapshot.draft.etag);
  assert.equal(s.dirty, true);
  await s.save();
  assert.equal(store.list().length, 0);
});

test("Recovery: unauthorized or mismatched comparison and archived/viewer restore never authorize writes", async () => {
  const { session: s, service, store } = await setup();
  s.change("retain after revocation", s.content());
  const load = service.load.bind(service);
  service.load = async () => {
    throw new EditorError(403, null);
  };
  await assert.rejects(s.readComparison());
  assert.equal(s.comparison, null);
  assert.equal(s.writable, false);
  assert.equal(store.list().length, 1);
  service.load = load;
  for (const scenario of ["archived", "viewer"]) {
    const f = new FixtureEditorService(scenario);
    const snap = await f.load("doc-1", "zh-CN");
    const readOnly = new EditorSession(f, snap, null, store);
    assert.throws(() => readOnly.restore(store.list()[0]));
    await readOnly.readComparison();
    await assert.rejects(readOnly.saveCompared());
  }
  const { session: other, service: bad } = await setup();
  bad.load = async () => {
    const snap = await load("doc-1", "zh-CN");
    snap.draft.value.documentId = "another";
    return snap;
  };
  await assert.rejects(other.readComparison());
  assert.equal(other.comparison, null);
});

test("Recovery diff: stable IDs retain added/removed/marks/attributes/order and render safe line changes", async () => {
  const { session: s } = await setup();
  const server = structuredClone(s.draft);
  s.draft.body.content = [...s.draft.body.content].reverse();
  assert(compareDrafts(s.draft, server).some((c) => c.kind === "moved"));
  s.draft.body.content.pop();
  s.draft.body.content.push({
    type: "paragraph",
    id: "new-block",
    content: [{ type: "text", text: "<script>safe as text</script>" }],
  });
  const changes = compareDrafts(s.draft, server);
  assert(changes.some((c) => c.id === "new-block" && c.kind === "added"));
  assert(changes.some((c) => c.kind === "removed"));
  assert.deepEqual(lineDiff("same\nlocal", "same\nserver"), [
    { kind: "same", text: "same" },
    { kind: "local", text: "local" },
    { kind: "server", text: "server" },
  ]);
  assert.equal(lineDiff("a\n".repeat(300), "b\n".repeat(300)), null);
});

test("Recovery: comparison cannot bypass invalid live editor content", async () => {
  const { session: s } = await setup();
  s.change("valid unsaved title", s.content());
  assert.throws(() =>
    s.change("invalid content", {
      type: "doc",
      content: [{ type: "html", attrs: { html: "<script>" } }],
    }),
  );
  await s.readComparison();
  assert.equal(s.comparable, true);
  await assert.rejects(s.saveCompared());
  await assert.rejects(s.retrySave());
  assert.equal(s.dirty, true);
});
