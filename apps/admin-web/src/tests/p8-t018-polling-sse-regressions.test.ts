import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { documentEditorSource } from "./documentEditorSource.ts";
import {
  parseAiAuthoringSseStream,
  parseProjectAiAskSseStream,
} from "../services/aiService.ts";
import { pendingBuildCompleted } from "../components/sites/sitePublications.ts";
import { mergeTransferJobPoll } from "../components/transfer/transferJobsModel.ts";
import { optionalLoadFailure } from "../utils/optionalLoad.ts";
import { startAdaptivePoll } from "../utils/adaptivePoll.ts";
import type { PublicationBuild } from "../services/siteService.ts";
import type { TransferJob } from "../services/transferService.ts";

function readSrc(relPath: string): string {
  return documentEditorSource(
    fileURLToPath(new URL(`../${relPath}`, import.meta.url)),
  );
}

function sseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test("P8-T018: authoring SSE truncated without done/error reports interruption, never success", async () => {
  let doneCalls = 0;
  const errors: Array<{ code?: string; status?: number; message: string }> = [];
  await parseAiAuthoringSseStream(
    sseStream(['event: delta\ndata: {"text":"partial"}\n\n']),
    {
      onDelta: () => {},
      onKdocPreview: () => {},
      onDone: () => {
        doneCalls += 1;
      },
      onError: (err) => errors.push(err),
    },
  );
  assert.equal(doneCalls, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "AI_STREAM_INTERRUPTED");
  assert.match(errors[0].message, /中断/);
});

test("P8-T018: ask SSE truncated without done/error reports interruption, never success", async () => {
  let doneCalls = 0;
  const errors: Array<{ code?: string; status?: number; message: string }> = [];
  await parseProjectAiAskSseStream(
    sseStream(['event: delta\ndata: {"text":"partial"}\n\n']),
    {
      onDelta: () => {},
      onCitations: () => {},
      onDone: () => {
        doneCalls += 1;
      },
      onError: (err) => errors.push(err),
    },
  );
  assert.equal(doneCalls, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "AI_STREAM_INTERRUPTED");
});

test("P8-T018: CRLF split across TCP chunks is not mis-split into false frame boundaries", async () => {
  const text =
    'event: delta\r\ndata: {"text":"跨块文本"}\r\n\r\n' +
    'event: done\r\ndata: {"finishReason":"stop"}\r\n\r\n';
  // Split both CRLF pairs between \r and \n to simulate two TCP reads.
  const firstSplit = text.indexOf("\r") + 1;
  const secondSplit = text.lastIndexOf("\r") + 1;
  let delta = "";
  let done = 0;
  await parseAiAuthoringSseStream(
    sseStream([
      text.slice(0, firstSplit),
      text.slice(firstSplit, secondSplit),
      text.slice(secondSplit),
    ]),
    {
      onDelta: (value) => {
        delta += value;
      },
      onKdocPreview: () => {},
      onDone: () => {
        done += 1;
      },
      onError: (err) => assert.fail(err.message),
    },
  );
  assert.equal(delta, "跨块文本");
  assert.equal(done, 1);
});

test("P8-T018: malformed SSE JSON frame is diagnosed instead of silently dropped", async () => {
  const errors: Array<{ code?: string; status?: number; message: string }> = [];
  let done = false;
  await parseAiAuthoringSseStream(
    sseStream(["event: delta\ndata: {not-json}\n\n"]),
    {
      onDelta: () => assert.fail("malformed frame must not be dispatched"),
      onKdocPreview: () => {},
      onDone: () => {
        done = true;
      },
      onError: (err) => errors.push(err),
    },
  );
  assert.equal(done, false);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "SSE_INVALID_FRAME");
  assert.equal(errors[0].status, 502);
});

test("P8-T018: aborting a stream cancels the reader and stays silent in handlers", async () => {
  let cancelled = false;
  let errored = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const controller = new AbortController();
  controller.abort();
  await parseAiAuthoringSseStream(
    body,
    {
      onDelta: () => {},
      onKdocPreview: () => {},
      onDone: () => {},
      onError: () => {
        errored = true;
      },
    },
    controller.signal,
  );
  assert.equal(cancelled, true);
  assert.equal(errored, false);
});

function buildJob(jobId: string, updatedAt: string): TransferJob {
  return {
    jobId,
    projectId: "p1",
    direction: "export",
    status: "running",
    jobType: "document_pdf_export",
    createdAt: updatedAt,
    updatedAt,
  } as unknown as TransferJob;
}

test("P8-T018: background poll never resets a list extended with 加载更多", () => {
  const pageOne = [buildJob("job-a", "2026-12-12T10:00:00Z")];
  const loaded = [
    buildJob("job-a", "2026-12-12T10:00:00Z"),
    buildJob("job-b", "2026-12-12T09:00:00Z"),
    buildJob("job-c", "2026-12-12T08:00:00Z"),
  ];
  const polledPage = [buildJob("job-a", "2026-12-12T10:00:05Z")];
  const merged = mergeTransferJobPoll(loaded, polledPage, true);
  assert.deepEqual(
    merged.map((job) => job.jobId),
    ["job-a", "job-b", "job-c"],
  );
  assert.equal(merged[0].updatedAt, "2026-12-12T10:00:05Z");
  assert.deepEqual(
    mergeTransferJobPoll(loaded, polledPage, false).map((job) => job.jobId),
    ["job-a"],
  );
  assert.equal(pageOne.length, 1);
});

function build(state: PublicationBuild["state"], id = "build-1") {
  return { buildId: id, state } as PublicationBuild;
}

test("P8-T018: historical succeeded builds never masquerade as a pending completion", () => {
  // First panel read: only history, no running build.
  assert.equal(
    pendingBuildCompleted(null, [build("succeeded"), build("failed", "b2")]),
    false,
  );
  // Repeated reads of a historical succeeded build must not call onActivated.
  const history = new Map<string, PublicationBuild["state"]>([
    ["build-1", "succeeded"],
  ]);
  assert.equal(pendingBuildCompleted(history, [build("succeeded")]), false);
  // Real queued -> succeeded transition still refreshes the live pointer once.
  const running = new Map<string, PublicationBuild["state"]>([
    ["build-1", "building"],
  ]);
  assert.equal(pendingBuildCompleted(running, [build("succeeded")]), true);
});

test("P8-T018: auxiliary load failures distinguish 404, auth, and transient 5xx", () => {
  assert.equal(
    optionalLoadFailure(
      Object.assign(new Error("missing"), { status: 404 }),
      "素材版本",
    ),
    null,
  );
  assert.match(
    optionalLoadFailure(
      Object.assign(new Error("denied"), { status: 403 }),
      "FAQ 分类",
    ) ?? "",
    /无权/,
  );
  assert.match(
    optionalLoadFailure(
      Object.assign(new Error("expired"), { status: 401 }),
      "空间目录",
    ) ?? "",
    /登录已失效/,
  );
  const transient =
    optionalLoadFailure(
      Object.assign(new Error("boom"), { status: 500 }),
      "导航预览",
    ) ?? "";
  assert.match(transient, /暂时不可用/);
  assert.match(transient, /重试/);
  assert.match(
    optionalLoadFailure(new TypeError("Failed to fetch"), "运行时目录") ?? "",
    /加载失败/,
  );
});

test("P8-T018: polling components use adaptivePoll, no naked setInterval", () => {
  const files = [
    "components/sites/PublicationBuildPanel.tsx",
    "components/sites/SitePreviewTab.tsx",
    "components/transfer/TransferJobsDrawer.tsx",
    "components/shell/ProjectAppShell.tsx",
    "components/editor/DocumentReferencePicker.tsx",
    "components/assets/AssetViewer.tsx",
    "components/assets/AssetCleanupControl.tsx",
    "components/notifications/OrganizationNotificationsView.tsx",
  ];
  for (const rel of files) {
    const src = readSrc(rel);
    assert.doesNotMatch(
      src,
      /setInterval\(/,
      `${rel} must not use a naked setInterval`,
    );
  }
  const publication = readSrc("components/sites/PublicationBuildPanel.tsx");
  assert.match(publication, /startAdaptivePoll/);
  assert.match(publication, /pendingBuildCompleted/);
  assert.match(publication, /if \(!pending\) return;/);
  const transfer = readSrc("components/transfer/TransferJobsDrawer.tsx");
  assert.match(transfer, /mergeTransferJobPoll/);
  assert.match(transfer, /loadedMoreRef/);
  const preview = readSrc("components/sites/SitePreviewTab.tsx");
  assert.match(preview, /mapWithConcurrency/);
  assert.match(preview, /readStoredPreviewId|storePreviewId/);
  assert.match(preview, /catch \{/);
  const shell = readSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shell, /document\.hidden/);
  assert.match(shell, /addEventListener\("focus", onFocus\)/);
  assert.match(
    shell,
    /addEventListener\("visibilitychange", onVisibilityChange\)/,
  );
});

test("P8-T018: AssetViewer aborts originals and revokes object URLs on unmount", () => {
  const viewer = readSrc("components/assets/AssetViewer.tsx");
  assert.match(viewer, /originalRequest\.current\?\.abort\(\)/);
  assert.match(viewer, /objectUrlsRef\.current/);
  assert.match(
    viewer,
    /for \(const url of objectUrlsRef\.current\) URL\.revokeObjectURL/,
  );
  assert.match(viewer, /releaseObjectUrl\(url, 1000\)/);
  const picker = readSrc("components/assets/AssetPickerModal.tsx");
  assert.match(picker, /downloadReleaseTimerRef/);
  assert.match(picker, /URL\.revokeObjectURL\(url\)/);
  const management = readSrc("components/assets/AssetManagementView.tsx");
  assert.match(management, /releaseObjectUrlLater/);
  assert.match(management, /scheduleFeedbackClear/);
});

test("P8-T018: feedback/dialog timers are ref-cleared, no naked fire-and-forget timeout", () => {
  const members = readSrc("components/members/MembersPermissionsView.tsx");
  assert.match(members, /feedbackTimerRef/);
  const orgMembers = readSrc(
    "components/organizations/OrganizationMembersView.tsx",
  );
  assert.match(orgMembers, /viewTimersRef/);
  assert.match(orgMembers, /scheduleViewTask/);
  const assets = readSrc("components/assets/AssetManagementView.tsx");
  assert.doesNotMatch(assets, /setTimeout\(\(\) => setFeedbackMsg\(null\)/);
});

test("P8-T018: silent catch patterns are gone from audited management views", () => {
  const files = [
    "components/sites/SiteSourcesTab.tsx",
    "components/sites/SiteNavigationTab.tsx",
    "components/sites/SiteThemeTab.tsx",
    "components/sites/SiteEntrypointsTab.tsx",
    "components/assets/AssetManagementView.tsx",
    "components/members/MembersPermissionsView.tsx",
    "components/ai/GenerateFaqDraftsModal.tsx",
    "components/ai/GenerateApiGuideModal.tsx",
    "components/faqs/FaqManagementView.tsx",
    "components/faqs/FaqEditorView.tsx",
    "components/snippets/SnippetManagementView.tsx",
    "components/spaces/SpaceDocumentsTab.tsx",
    "components/templates/TemplateLibraryView.tsx",
  ];
  for (const rel of files) {
    const src = readSrc(rel);
    assert.doesNotMatch(
      src,
      /catch\(\(\) => \[\]\)|catch\(\(\) => \{\}\)/,
      rel,
    );
  }
  const notifications = readSrc(
    "components/notifications/OrganizationNotificationsView.tsx",
  );
  assert.match(notifications, /deliveryFilterRef/);
  assert.match(notifications, /startAdaptivePoll/);
  assert.match(notifications, /restrict\(\)/);
  assert.doesNotMatch(notifications, /pollTimer\.current/);
});

test("P8-T018: adaptivePoll enforces an attempt budget and supports a delayed first tick", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = globalThis;
  try {
    const controller = new AbortController();
    let attempts = 0;
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 5,
      maxDelayMs: 5,
      maxAttempts: 3,
      poll: async () => {
        attempts += 1;
        return true;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    stop();
    assert.equal(attempts, 3, "poll must stop at the absolute attempt budget");

    let delayed = 0;
    const delayedController = new AbortController();
    const stopDelayed = startAdaptivePoll({
      signal: delayedController.signal,
      initialDelayMs: 40,
      maxDelayMs: 40,
      immediate: false,
      poll: async () => {
        delayed += 1;
        return false;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(delayed, 0, "immediate:false must not poll before the delay");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(delayed, 1);
    stopDelayed();
    assert.ok(controller.signal.aborted === false);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
