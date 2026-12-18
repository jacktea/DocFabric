import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  AutosaveScheduler,
  DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
  DOCUMENT_AUTOSAVE_JITTER_RATIO,
  DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
} from "../editor/contentSessionPrimitives.ts";
import {
  DocumentAutosaveController,
  WorkspaceTransitionGuard,
  canSilentSwitchSave,
} from "../editor/documentAutosave.ts";
import { DraftRecoveryStore, recoveryScope } from "../editor/draftRecovery.ts";
import { EditorSession } from "../editor/editorSession.ts";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorError, HttpEditorService } from "../services/editorService.ts";

class MemoryStorage implements Storage {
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

class FakeClock {
  nowMs = 1_000;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now = () => this.nowMs;

  setTimer = (fn: () => void, ms: number) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.nowMs + Math.max(0, ms), fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimer = (id: ReturnType<typeof setTimeout>) => {
    this.timers.delete(id as unknown as number);
  };

  advanceBy(ms: number) {
    const target = this.nowMs + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, entry] of this.timers.entries()) {
        if (entry.at <= target && entry.at < earliestAt) {
          earliestAt = entry.at;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = this.timers.get(earliestId)!;
      this.timers.delete(earliestId);
      this.nowMs = entry.at;
      entry.fn();
    }
    this.nowMs = target;
  }

  activeCount() {
    return this.timers.size;
  }
}

function paragraphDoc(text: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "blk-1" },
        content: text ? [{ type: "text", text }] : [],
      },
    ],
  };
}

test("AutosaveScheduler: stop-typing debounce, maxWait floor, and +/-15% jitter bounds", () => {
  const clock = new FakeClock();
  let flushes = 0;

  // random = 0.5 -> zero jitter -> exact 2800ms debounce and 8000ms maxWait
  const scheduler = new AutosaveScheduler(
    () => {
      flushes += 1;
    },
    {
      delayMs: 2800,
      maxWaitMs: 8000,
      jitterRatio: 0.15,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    },
  );

  // Continuous typing every 1500ms keeps resetting the 2800ms debounce timer,
  // so nothing flushes prematurely; maxWait forces a flush at t=1000+8000=9000.
  scheduler.schedule(); // t=1000, maxWait at t=9000
  for (let i = 0; i < 4; i++) {
    clock.advanceBy(1500); // t=2500, 4000, 5500, 7000
    assert.equal(flushes, 0);
    scheduler.schedule();
  }
  // t=7000: debounce at 9800, maxWait still at 9000
  clock.advanceBy(1999); // t=8999
  assert.equal(flushes, 0);
  clock.advanceBy(1); // t=9000 -> maxWait fires
  assert.equal(flushes, 1);
  assert.equal(scheduler.pending, false);

  // After stop typing, single edit waits full 2800ms then fires once.
  scheduler.schedule();
  clock.advanceBy(2799);
  assert.equal(flushes, 1);
  clock.advanceBy(1);
  assert.equal(flushes, 2);

  // Check jitter range boundaries (-15% and +15%)
  const minClock = new FakeClock();
  let minFlushes = 0;
  const minSched = new AutosaveScheduler(
    () => {
      minFlushes += 1;
    },
    {
      delayMs: DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
      maxWaitMs: DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
      jitterRatio: DOCUMENT_AUTOSAVE_JITTER_RATIO,
      now: minClock.now,
      random: () => 0,
      setTimer: minClock.setTimer,
      clearTimer: minClock.clearTimer,
    },
  );
  minSched.schedule();
  minClock.advanceBy(Math.round(DOCUMENT_AUTOSAVE_DEBOUNCE_MS * 0.85) - 1);
  assert.equal(minFlushes, 0);
  minClock.advanceBy(1);
  assert.equal(minFlushes, 1);

  const maxClock = new FakeClock();
  let maxFlushes = 0;
  const maxSched = new AutosaveScheduler(
    () => {
      maxFlushes += 1;
    },
    {
      delayMs: DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
      maxWaitMs: DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
      jitterRatio: DOCUMENT_AUTOSAVE_JITTER_RATIO,
      now: maxClock.now,
      random: () => 1,
      setTimer: maxClock.setTimer,
      clearTimer: maxClock.clearTimer,
    },
  );
  maxSched.schedule();
  maxClock.advanceBy(Math.round(DOCUMENT_AUTOSAVE_DEBOUNCE_MS * 1.15) - 1);
  assert.equal(maxFlushes, 0);
  maxClock.advanceBy(1);
  assert.equal(maxFlushes, 1);
});

test("DocumentAutosaveController: continuous edits defer remote save, flush on blur/visibility, keep local recovery fast", async () => {
  const service = new FixtureEditorService();
  let saveCalls = 0;
  const origSave = service.save.bind(service);
  service.save = async (...args) => {
    saveCalls += 1;
    return origSave(...args);
  };

  const storage = new MemoryStorage();
  const snapshot = await service.load("doc-1", "zh-CN");
  const recovery = new DraftRecoveryStore(
    recoveryScope("/api/v1", snapshot),
    storage,
  );
  const session = new EditorSession(service, snapshot, null, recovery);
  const clock = new FakeClock();

  const saves: Promise<void>[] = [];
  const controller = new DocumentAutosaveController(
    session,
    () => {
      const p = session.save();
      saves.push(p);
      return p;
    },
    {
      delayMs: DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
      maxWaitMs: DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
      jitterRatio: DOCUMENT_AUTOSAVE_JITTER_RATIO,
      now: clock.now,
      random: () => 0.5,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    },
  );

  // Rapid continuous typing resets remote debounce timer across 4s -> 0 remote saves yet.
  for (let i = 1; i <= 4; i++) {
    session.change(`输入阶段 ${i}`, paragraphDoc(`段落 ${i}`));
    clock.advanceBy(1000);
    assert.equal(saveCalls, 0);
  }
  // Wait remaining debounce window (at t=4000s step, last edit was at t=3000 -> +1800ms)
  clock.advanceBy(1800);
  await Promise.all(saves);
  assert.equal(saveCalls, 1);
  assert.equal(session.dirty, false);

  // Local recovery still works synchronously via flush/write on edit before remote flush.
  session.change("失焦前新标题", paragraphDoc("需要立刻落盘"));
  recovery.flush();
  assert.equal(storage.writes >= 1, true);
  assert.equal(recovery.list().length, 1);

  // Window blur / hidden triggers flushIfEligible when writable & clean-context
  controller.flushIfEligible();
  await Promise.all(saves);
  assert.equal(saveCalls, 2);
  assert.equal(session.dirty, false);
  assert.equal(recovery.list().length, 0);

  // Offline/suspended blocks blur flush
  session.change("离线草稿", paragraphDoc("离线正文"));
  session.setOffline(true);
  controller.flushIfEligible();
  assert.equal(saveCalls, 2);

  controller.dispose();
});

test("EditorSession: reverting edits back to persisted baseline clears dirty & cancels autosave with zero network requests", async () => {
  const service = new FixtureEditorService();
  let saveCalls = 0;
  const origSave = service.save.bind(service);
  service.save = async (...args) => {
    saveCalls += 1;
    return origSave(...args);
  };

  const storage = new MemoryStorage();
  const snapshot = await service.load("doc-1", "zh-CN");
  const recovery = new DraftRecoveryStore(
    recoveryScope("/api/v1", snapshot),
    storage,
  );
  const session = new EditorSession(service, snapshot, null, recovery);
  const clock = new FakeClock();
  const controller = new DocumentAutosaveController(
    session,
    () => session.save(),
    {
      delayMs: DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
      maxWaitMs: DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
      jitterRatio: 0,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    },
  );

  const originalTitle = session.draft.title;
  const originalAudience = session.draft.audience;
  const originalContent = structuredClone(session.content());

  // 1. Edit title + body -> dirty = true, recovery scheduled, autosave pending.
  session.change("临时标题", paragraphDoc("临时改动"));
  assert.equal(session.dirty, true);
  assert.equal(clock.activeCount() > 0, true);

  // Undo back to exact original title & body -> zero network calls, dirty=false, timer cancelled.
  session.change(originalTitle, originalContent);
  assert.equal(session.dirty, false);
  assert.equal(clock.activeCount(), 0);
  recovery.flush();
  assert.equal(recovery.list().length, 0);
  clock.advanceBy(DOCUMENT_AUTOSAVE_MAX_WAIT_MS);
  assert.equal(saveCalls, 0);

  // 2. Edit audience & revert back -> zero network calls.
  const altAudience = originalAudience === "Internal" ? "Customer" : "Internal";
  session.setAudience(altAudience);
  assert.equal(session.dirty, true);
  session.setAudience(originalAudience);
  assert.equal(session.dirty, false);
  clock.advanceBy(DOCUMENT_AUTOSAVE_MAX_WAIT_MS);
  assert.equal(saveCalls, 0);

  // 3. Reverting while a save is IN FLIGHT must NOT clear dirty prematurely!
  let releaseSave!: () => void;
  service.save = async (...args) => {
    saveCalls += 1;
    await new Promise<void>((r) => {
      releaseSave = r;
    });
    return origSave(...args);
  };
  session.change("正在飞向服务端的新标题", paragraphDoc("新正文"));
  const inFlight = session.save();
  assert.equal(session.savingDraft, true);
  session.change(originalTitle, originalContent);
  assert.equal(
    session.dirty,
    true,
    "dirty must stay true while save is in flight",
  );
  releaseSave();
  await inFlight;
  // Saved state is now "正在飞向服务端的新标题", while local reverted to originalTitle -> still dirty!
  assert.equal(session.dirty, true);

  controller.dispose();
});

test("Single round-trip ETag sync: zero getDocument calls on save() & restoreFromRevision(), governance update uses synced ETag", async () => {
  const service = new FixtureEditorService();
  let getDocCalls = 0;
  let saveCalls = 0;
  const origGetDoc = service.getDocument.bind(service);
  const origSave = service.save.bind(service);
  service.getDocument = async (...args) => {
    getDocCalls += 1;
    return origGetDoc(...args);
  };
  service.save = async (...args) => {
    saveCalls += 1;
    return origSave(...args);
  };

  const snapshot = await service.load("doc-1", "zh-CN");
  const initialDocEtag = snapshot.documentEtag;
  const initialGovEtag = snapshot.governance.etag;
  const session = new EditorSession(service, snapshot);

  session.change("新标题触发保存", paragraphDoc("单往返测试"));
  await session.save();

  assert.equal(saveCalls, 1);
  assert.equal(
    getDocCalls,
    0,
    "save() must not issue a second getDocument request",
  );
  assert.notEqual(session.snapshot.documentEtag, initialDocEtag);
  assert.notEqual(session.snapshot.governance.etag, initialGovEtag);

  // Immediately update governance without any extra GET -> succeeds with updated ETag!
  const gov = await session.updateGovernance({
    ownerUserId: "user-admin",
    reviewDate: null,
    expirationDate: null,
  });
  assert.equal(gov.ownerUserId, "user-admin");
  assert.equal(getDocCalls, 0);

  // restoreFromRevision also updates documentEtag/governance.etag from save response without getDocument
  service.revisions.push({
    documentId: "doc-1",
    locale: "zh-CN",
    revision: 99,
    sourceWorkingCopyVersion: "wc-99",
    title: "修订 99",
    audience: "Customer",
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  await session.restoreFromRevision(service.revisions[0]);
  assert.equal(
    getDocCalls,
    0,
    "restoreFromRevision() must not call getDocument",
  );
  assert.equal(session.draft.title, "修订 99");
});

test("HttpEditorService.save parses X-Document-* headers and compresses payloads >= 16 KiB with gzip", async () => {
  const { service } = { service: new FixtureEditorService() };
  const snap = await service.load("doc-1", "zh-CN");
  const captured: {
    url: string;
    headers: Headers;
    body: BodyInit | null | undefined;
  }[] = [];

  const transport: typeof fetch = async (input, init = {}) => {
    captured.push({
      url: String(input),
      headers: new Headers(init.headers),
      body: init.body,
    });
    return new Response(
      JSON.stringify({
        ...snap.draft.value,
        workingCopyVersion: "wc-next",
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          ETag: '"wc-next"',
          "X-Document-ETag": '"doc-sync-1"',
          "X-Document-Governance-ETag": '"gov-sync-1"',
        },
      },
    );
  };

  const http = new HttpEditorService("https://core.invalid", "tok", transport);

  // Small payload stays plain string JSON (preserves existing adapter tests)
  const smallRes = await http.save(
    "doc-1",
    "zh-CN",
    {
      title: "Small",
      audience: "Customer",
      body: snap.draft.value.body,
      expectedApprovedRevision: 17,
    },
    '"wc-1"',
  );
  assert.equal(typeof captured[0].body, "string");
  assert.equal(captured[0].headers.get("Content-Encoding"), null);
  assert.equal(smallRes.documentEtag, '"doc-sync-1"');
  assert.equal(smallRes.governanceEtag, '"gov-sync-1"');

  // Large compressible payload (>= 16 KiB) uses gzip Content-Encoding and roundtrips losslessly
  const largeBlocks = Array.from({ length: 120 }, (_, i) => ({
    type: "paragraph" as const,
    id: `p-${i}`,
    content: [
      {
        type: "text" as const,
        text: `重复的可压缩长段落正文内容用于验证请求体压缩传输 #${i} `.repeat(
          3,
        ),
      },
    ],
  }));
  const largeInput = {
    title: "Large Doc",
    audience: "Customer" as const,
    body: {
      schema: "kdoc" as const,
      version: 1 as const,
      type: "document" as const,
      content: largeBlocks,
    },
    expectedApprovedRevision: 17,
  };
  await http.save("doc-1", "zh-CN", largeInput, '"wc-next"');
  assert.equal(captured[1].headers.get("Content-Encoding"), "gzip");
  assert.ok(captured[1].body instanceof Uint8Array);
  const decompressed = JSON.parse(
    gunzipSync(captured[1].body as Uint8Array).toString("utf8"),
  );
  assert.deepEqual(decompressed, largeInput);

  // Multi-byte UTF-8 Chinese doc with string length < 16_384 but UTF-8 byte length >= 16_384 still compresses
  const chineseText = "中文高并发文档编辑压缩验证".repeat(500); // 6000 chars -> 18000 UTF-8 bytes
  assert.ok(chineseText.length < 16_384);
  const chineseInput = {
    title: "中文多字节压缩",
    audience: "Customer" as const,
    body: {
      schema: "kdoc" as const,
      version: 1 as const,
      type: "document" as const,
      content: [
        {
          type: "paragraph" as const,
          id: "p-zh",
          content: [{ type: "text" as const, text: chineseText }],
        },
      ],
    },
    expectedApprovedRevision: 17,
  };
  await http.save("doc-1", "zh-CN", chineseInput, '"wc-next"');
  assert.equal(captured[2].headers.get("Content-Encoding"), "gzip");
  assert.ok(captured[2].body instanceof Uint8Array);
  assert.deepEqual(
    JSON.parse(gunzipSync(captured[2].body as Uint8Array).toString("utf8")),
    chineseInput,
  );

  // Very large payload (> 350 KiB) must NOT deadlock TransformStream backpressure
  const hugeBlocks = Array.from({ length: 2_600 }, (_, i) => ({
    type: "paragraph" as const,
    id: `huge-${i}`,
    content: [
      {
        type: "text" as const,
        text: `High-concurrency draft editing stream backpressure regression payload block #${String(i).padStart(4, "0")}`,
      },
    ],
  }));
  const hugeInput = {
    title: "Huge No-Deadlock Doc",
    audience: "Customer" as const,
    body: {
      schema: "kdoc" as const,
      version: 1 as const,
      type: "document" as const,
      content: hugeBlocks,
    },
    expectedApprovedRevision: 17,
  };
  const hugePayloadSize = Buffer.byteLength(JSON.stringify(hugeInput), "utf8");
  assert.ok(
    hugePayloadSize > 350 * 1024,
    `expected >350 KiB payload, got ${hugePayloadSize}`,
  );
  await Promise.race([
    http.save("doc-1", "zh-CN", hugeInput, '"wc-next"'),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("compressGzipJsonPayload deadlocked")),
        5000,
      ),
    ),
  ]);
  assert.equal(captured[3].headers.get("Content-Encoding"), "gzip");
  assert.ok(captured[3].body instanceof Uint8Array);
  assert.deepEqual(
    JSON.parse(gunzipSync(captured[3].body as Uint8Array).toString("utf8")),
    hugeInput,
  );
});

test("WorkspaceTransitionGuard: smooth silent switch, awaits in-flight save, coalesces rapid clicks, and falls back safely on conflict/offline/rejection", async () => {
  const clock = new FakeClock();
  const switched: string[] = [];
  const modals: string[] = [];

  // 1. Dirty draft triggers silent save and switches smoothly with zero popup
  const service = new FixtureEditorService();
  let resolveSave: (() => void) | null = null;
  const origSave = service.save.bind(service);
  service.save = async (...args) => {
    if (resolveSave) {
      await new Promise<void>((r) => {
        const done = r;
        const cur = resolveSave;
        resolveSave = () => {
          cur?.();
          done();
        };
      });
    }
    return origSave(...args);
  };
  const session = new EditorSession(
    service,
    await service.load("doc-1", "zh-CN"),
  );

  const bridge = () => ({
    isDirty: () =>
      session.dirty ||
      session.savingDraft ||
      session.busy ||
      session.pendingOperation,
    canSilentSave: () => canSilentSwitchSave(session),
    silentSaveNow: async () => {
      try {
        await session.flushSave();
        return (
          !session.dirty &&
          !session.savingDraft &&
          !session.blocked &&
          !session.conflict &&
          !session.error
        );
      } catch {
        return false;
      }
    },
    saveNow: async () => false,
    discardNow: () => session.discardWorkingChanges(),
    getBlockReason: () => session.error,
  });

  const guard = new WorkspaceTransitionGuard({
    getBridge: bridge,
    onFallbackModal: (pending) => modals.push(pending.label),
  });

  session.change("自动切换标题", paragraphDoc("需要静默保存"));
  const res1 = await guard.request("切换文档 B", () => switched.push("doc-B"));
  assert.equal(res1, "switched");
  assert.deepEqual(switched, ["doc-B"]);
  assert.equal(modals.length, 0);
  assert.equal(session.dirty, false);

  // 2. While save is IN FLIGHT, rapid clicks (doc-C then doc-D) wait and execute only latest doc-D
  let gate!: () => void;
  service.save = async (...args) => {
    await new Promise<void>((r) => {
      gate = r;
    });
    return origSave(...args);
  };
  session.change("在途保存标题", paragraphDoc("在途正文"));
  const inFlight = session.save();
  assert.equal(session.savingDraft, true);

  const pC = guard.request("切换文档 C", () => switched.push("doc-C"));
  const pD = guard.request("切换文档 D", () => switched.push("doc-D"));
  gate();
  await inFlight;
  const [rC, rD] = await Promise.all([pC, pD]);
  assert.equal(rC, "superseded");
  assert.equal(rD, "switched");
  assert.deepEqual(switched, ["doc-B", "doc-D"]);
  assert.equal(modals.length, 0);

  // 3. Failure scenarios (412 conflict, 409 approval mismatch, 403 forbidden, 404 revoked, 409 archived, offline, invalid KDoc)
  // MUST abort silent switch, keep local draft, and invoke explicit fallback modal!
  for (const status of [412, 409, 403, 404] as const) {
    const errSession = new EditorSession(
      new FixtureEditorService(),
      await new FixtureEditorService().load("doc-1", "zh-CN"),
    );
    const localErrService = errSession.service;
    localErrService.save = async () => {
      throw new EditorError(
        status,
        status === 409 ? { code: "ARCHIVED" } : null,
      );
    };
    const localModals: string[] = [];
    const localSwitched: string[] = [];
    const errGuard = new WorkspaceTransitionGuard({
      getBridge: () => ({
        isDirty: () =>
          errSession.dirty || errSession.savingDraft || errSession.busy,
        canSilentSave: () => canSilentSwitchSave(errSession),
        silentSaveNow: async () => {
          try {
            await errSession.flushSave();
            return (
              !errSession.dirty &&
              !errSession.blocked &&
              !errSession.conflict &&
              !errSession.error
            );
          } catch {
            return false;
          }
        },
        saveNow: async () => false,
        discardNow: () => errSession.discardWorkingChanges(),
        getBlockReason: () => errSession.error,
      }),
      onFallbackModal: (p) => localModals.push(p.label),
    });
    errSession.change(`保留本地输入-${status}`, paragraphDoc("绝不丢失"));
    const outcome = await errGuard.request(`切换-${status}`, () =>
      localSwitched.push("nope"),
    );
    assert.equal(outcome, "fallback_modal", `status ${status} must fall back`);
    assert.deepEqual(localSwitched, []);
    assert.deepEqual(localModals, [`切换-${status}`]);
    assert.equal(errSession.draft.title, `保留本地输入-${status}`);
    assert.equal(errSession.dirty, true);
    assert.equal(errSession.blocked, true);
  }

  // Offline and invalid KDoc also fall back cleanly without attempting save
  const offlineSession = new EditorSession(
    new FixtureEditorService(),
    await new FixtureEditorService().load("doc-1", "zh-CN"),
  );
  offlineSession.change("离线编辑", paragraphDoc("离线正文"));
  offlineSession.setOffline(true);
  const offlineModals: string[] = [];
  const offGuard = new WorkspaceTransitionGuard({
    getBridge: () => ({
      isDirty: () => offlineSession.dirty,
      canSilentSave: () => canSilentSwitchSave(offlineSession),
      silentSaveNow: async () => false,
      saveNow: async () => false,
      discardNow: () => offlineSession.discardWorkingChanges(),
    }),
    onFallbackModal: (p) => offlineModals.push(p.label),
  });
  const offRes = await offGuard.request("离线切换", () =>
    switched.push("nope"),
  );
  assert.equal(offRes, "fallback_modal");
  assert.deepEqual(offlineModals, ["离线切换"]);
  assert.equal(offlineSession.draft.title, "离线编辑");

  const invalidSession = new EditorSession(
    new FixtureEditorService(),
    await new FixtureEditorService().load("doc-1", "zh-CN"),
  );
  invalidSession.change("有效本地输入", paragraphDoc("前置内容"));
  assert.throws(() =>
    invalidSession.change("非法节点", {
      type: "doc",
      content: [{ type: "html", attrs: { html: "<script>bad</script>" } }],
    }),
  );
  assert.equal(canSilentSwitchSave(invalidSession), false);
  assert.equal(invalidSession.draft.title, "有效本地输入");
  clock.advanceBy(1);
});

test("EditorSession offline race & saveCompared persistedBaseline sync (P8-T030 review regressions)", async () => {
  // 1. In-flight save() + setOffline(true) with NO further edits -> 200 clears dirty & unblocks
  const svc1 = new FixtureEditorService();
  const origSave1 = svc1.save.bind(svc1);
  let release1!: () => void;
  let blockSave1 = true;
  svc1.save = async (...args) => {
    if (blockSave1) {
      await new Promise<void>((r) => {
        release1 = r;
      });
    }
    return origSave1(...args);
  };
  const session1 = new EditorSession(svc1, await svc1.load("doc-1", "zh-CN"));
  session1.change("飞行中断网无新增编辑", paragraphDoc("正文1"));
  const save1 = session1.save();
  session1.setOffline(true);
  assert.equal(session1.blocked, true);
  blockSave1 = false;
  release1();
  await save1;
  assert.equal(session1.dirty, false);
  assert.equal(session1.blocked, false);
  assert.equal(session1.error, "");
  session1.setOffline(false);
  session1.change("恢复在线后的新编辑", paragraphDoc("正文2"));
  await session1.save();
  assert.equal(session1.dirty, false);

  // 2. In-flight save() + concurrent edit + setOffline(true) -> keeps dirty, blocked, and offline error
  const svc2 = new FixtureEditorService();
  const origSave2 = svc2.save.bind(svc2);
  let release2!: () => void;
  svc2.save = async (...args) => {
    await new Promise<void>((r) => {
      release2 = r;
    });
    return origSave2(...args);
  };
  const session2 = new EditorSession(svc2, await svc2.load("doc-1", "zh-CN"));
  session2.change("首批修改", paragraphDoc("v1"));
  const save2 = session2.save();
  session2.change("飞行中追加修改", paragraphDoc("v2"));
  session2.setOffline(true);
  release2();
  await save2;
  assert.equal(session2.dirty, true);
  assert.equal(session2.blocked, true);
  assert.match(session2.error, /网络已断开/);

  // 3. saveCompared() updates persistedBaseline before save(), so failed save does not short-circuit on stale baseline
  const svc3 = new FixtureEditorService();
  const initialSnap = await svc3.load("doc-1", "zh-CN");
  const originalTitle = initialSnap.draft.value.title;
  const session3 = new EditorSession(svc3, initialSnap);
  const originalContent = session3.content();

  // Advance server draft externally to trigger 412 conflict on stale etag
  await svc3.save(
    "doc-1",
    "zh-CN",
    {
      title: "服务端先行版本",
      audience: initialSnap.draft.value.audience,
      body: initialSnap.draft.value.body,
      expectedApprovedRevision: initialSnap.draft.value.approvedRevision,
    },
    initialSnap.draft.etag,
  );
  session3.change("本地冲突修改", paragraphDoc("本地"));
  await assert.rejects(() => session3.save());
  assert.equal(session3.conflict, true);
  await session3.readComparison();
  svc3.save = async () => {
    throw new EditorError(500, { message: "transient failure" });
  };
  await assert.rejects(() => session3.saveCompared());
  session3.change(originalTitle, originalContent);
  assert.equal(
    session3.dirty,
    true,
    "reverting to pre-conflict baseline after failed saveCompared must keep dirty=true",
  );
});

test("UI wiring: DocumentEditor and SpaceWorkspaceView connect DocumentAutosaveController, blur/visibility flush, and WorkspaceTransitionGuard", () => {
  const srcRoot = path.resolve(import.meta.dirname, "..");
  const docEditorSrc = fs.readFileSync(
    path.join(srcRoot, "components/editor/DocumentEditor.tsx"),
    "utf8",
  );
  const workspaceSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );

  assert.match(docEditorSrc, /new DocumentAutosaveController\(/);
  assert.match(
    docEditorSrc,
    /window\.addEventListener\("blur",\s*onWindowBlur\)/,
  );
  assert.match(
    docEditorSrc,
    /document\.addEventListener\("visibilitychange",\s*onVisibilityChange\)/,
  );
  assert.match(
    docEditorSrc,
    /if\s*\(embeddedInWorkspace\s*&&\s*onSelectLocale\)/,
  );
  assert.match(docEditorSrc, /canSilentSwitchSave\(session\)/);
  assert.match(docEditorSrc, /canSilentSave:/);
  assert.match(docEditorSrc, /silentSaveNow:/);
  assert.match(
    docEditorSrc,
    /s\.dirty\s*\|\|\s*s\.savingDraft\s*\|\|\s*s\.busy\s*\|\|\s*s\.pendingOperation/,
  );

  assert.match(workspaceSrc, /new WorkspaceTransitionGuard\(/);
  assert.match(workspaceSrc, /transitionGuardRef\.current\?\.request\(/);
  assert.match(workspaceSrc, /suspendAutoSave=\{pendingTransition !== null\}/);
});
