import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import { DraftRecoveryStore, recoveryScope } from "../editor/draftRecovery.ts";
import { createConcurrencyQueue } from "../editor/referenceLookups.ts";

class CountingStorage implements Storage {
  values = new Map<string, string>();
  writes = 0;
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
    this.writes += 1;
    this.values.set(key, value);
  }
}

test("EditorSession: keystrokes notify content subscribers without structural re-renders", async () => {
  const service = new FixtureEditorService();
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);
  let structural = 0;
  let content = 0;
  session.subscribe(() => {
    structural += 1;
  });
  session.subscribeContent(() => {
    content += 1;
  });
  session.change("first", session.content());
  session.change("second", session.content());
  session.change("third", session.content());
  // The dirty transition re-renders once; later keystrokes are content-only.
  assert.equal(structural, 1);
  assert.equal(content, 3);
});

test("DraftRecoveryStore: debounced writes collapse keystrokes and flush once", async () => {
  const service = new FixtureEditorService();
  const snapshot = await service.load("doc-1", "zh-CN");
  const storage = new CountingStorage();
  const store = new DraftRecoveryStore(
    recoveryScope("/api/v1", snapshot),
    storage,
  );
  const session = new EditorSession(service, snapshot, null, store);
  session.change("one", session.content());
  session.change("two", session.content());
  session.change("three", session.content());
  // Debounce window: nothing is serialized synchronously per keystroke.
  assert.equal(storage.writes, 0);
  store.flush();
  assert.equal(storage.writes, 1);
  const record = store.list()[0];
  assert.equal(record?.draft.title, "three");
});

test("reference lookups run with bounded concurrency", async () => {
  const queue = createConcurrencyQueue(3);
  let active = 0;
  let maxActive = 0;
  const tasks = Array.from({ length: 20 }, () => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return true;
  });
  const results = await Promise.all(tasks.map((task) => queue.enqueue(task)));
  assert.equal(results.every(Boolean), true);
  assert.equal(maxActive, 3);
});

test("previewHost deduplicates and caches document title lookups", async () => {
  const { createPreviewHost } = await import("../editor/previewHost.ts");
  let calls = 0;
  const host = createPreviewHost({
    locale: "zh-CN",
    projectId: "p-1",
    assetService: {} as never,
    snippetService: {} as never,
    editorService: {
      getDocument: async () => {
        calls += 1;
        return {
          value: {
            projectId: "p-1",
            variants: [{ locale: "zh-CN", title: "目标文档" }],
          },
        };
      },
    } as never,
  });
  const [first, second] = await Promise.all([
    host.documentTitles!.getDocumentTitle("d-1", "zh-CN"),
    host.documentTitles!.getDocumentTitle("d-1", "zh-CN"),
  ]);
  assert.deepEqual(first, { title: "目标文档" });
  assert.deepEqual(second, { title: "目标文档" });
  assert.equal(calls, 1);
  await host.documentTitles!.getDocumentTitle("d-1", "zh-CN");
  assert.equal(calls, 1);
});
