import { FixtureAnnotationService } from "../fixtures/services/annotationServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AnnotationServiceError,
  HttpAnnotationService,
  describeAnnotationProblem,
  type DocumentAnnotationThread,
} from "../services/annotationService.ts";
import {
  applyMentionCandidate,
  detectActiveMentionQuery,
  formatAnnotationAnchorQuote,
  formatAnnotationContextLabel,
  orderAndFilterAnnotationThreads,
  reconcileMentionedUserIds,
  segmentAnnotationCommentBody,
} from "../components/annotations/annotationMentionModel.ts";
import {
  buildReviewProseMirrorDoc,
  resolveReviewAnnotationAnchors,
} from "../components/editor/reviewAnnotationAnchor.ts";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(adminSrcRoot, "../../..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

function withMockFetch(
  handler: typeof fetch,
  fn: () => Promise<void>,
): Promise<void> {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return fn().finally(() => {
    globalThis.fetch = orig;
  });
}

test("HttpAnnotationService: covers all 12 Core 0.92.0 operations, Idempotency-Key, If-Match, ETag, and Problem mapping", async () => {
  const requests: Array<{
    url: string;
    method: string;
    headers: Headers;
    bodyText: string;
  }> = [];

  const mockThread = (
    status: "open" | "resolved" = "open",
  ): DocumentAnnotationThread => ({
    threadId: "at_01",
    organizationId: "org-1",
    projectId: "proj-1",
    documentId: "doc-1",
    locale: "zh-CN",
    status,
    anchor: {
      kind: "text_range",
      startBlockId: "b-1",
      endBlockId: "b-1",
      exactText: "核心文本",
      prefix: "",
      suffix: "",
      startOffset: 0,
      endOffset: 4,
    },
    anchorContext: { source: "working_copy", revisionNumber: null },
    createdBy: { userId: "u-1", displayName: "李文华", username: "wenhua" },
    resolvedBy: null,
    resolvedAt: null,
    commentCount: 1,
    lastActivityAt: "2026-12-01T10:00:00Z",
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    etag: '"at_01-v1"',
    canResolve: true,
    canReopen: true,
    canDelete: true,
    comments: [
      {
        commentId: "ac_01",
        threadId: "at_01",
        isRoot: true,
        body: "测试批注",
        author: { userId: "u-1", displayName: "李文华", username: "wenhua" },
        mentions: [],
        editedAt: null,
        deletedAt: null,
        createdAt: "2026-12-01T10:00:00Z",
        updatedAt: "2026-12-01T10:00:00Z",
        etag: '"ac_01-v1"',
        canEdit: true,
        canDelete: false,
      },
    ],
  });

  await withMockFetch(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const bodyText = req.method === "GET" ? "" : await req.clone().text();
      requests.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        bodyText,
      });

      const pathname = new URL(req.url, "http://localhost").pathname;
      if (req.method === "GET" && pathname.endsWith("/annotation-threads")) {
        return new Response(
          JSON.stringify({
            documentId: "doc-1",
            locale: "zh-CN",
            openCount: 1,
            resolvedCount: 0,
            items: [mockThread("open")],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (req.method === "POST" && pathname.endsWith("/annotation-threads")) {
        return new Response(JSON.stringify(mockThread("open")), {
          status: 201,
          headers: {
            "Content-Type": "application/json",
            ETag: '"at_01-header"',
          },
        });
      }
      if (
        req.method === "GET" &&
        pathname.endsWith("/annotation-threads/at_01")
      ) {
        return new Response(JSON.stringify(mockThread("open")), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"at_01-v1"',
          },
        });
      }
      if (
        req.method === "DELETE" &&
        pathname.endsWith("/annotation-threads/at_01")
      ) {
        return new Response(null, { status: 204 });
      }
      if (req.method === "POST" && pathname.endsWith("/comments")) {
        return new Response(JSON.stringify(mockThread("open").comments[0]), {
          status: 201,
          headers: {
            "Content-Type": "application/json",
            ETag: '"ac_02-v1"',
          },
        });
      }
      if (req.method === "PATCH" && pathname.endsWith("/comments/ac_02")) {
        return new Response(JSON.stringify(mockThread("open").comments[0]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"ac_02-v2"',
          },
        });
      }
      if (req.method === "DELETE" && pathname.endsWith("/comments/ac_02")) {
        return new Response(null, { status: 204 });
      }
      if (req.method === "POST" && pathname.endsWith("/resolve")) {
        return new Response(JSON.stringify(mockThread("resolved")), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"at_01-v2"' },
        });
      }
      if (req.method === "POST" && pathname.endsWith("/reopen")) {
        return new Response(JSON.stringify(mockThread("open")), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"at_01-v3"' },
        });
      }
      if (pathname.endsWith("/annotation-mention-candidates")) {
        return new Response(
          JSON.stringify({
            items: [{ userId: "u-2", displayName: "陈思琪", username: "siqi" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (pathname.endsWith("/annotations/inbox")) {
        return new Response(
          JSON.stringify({
            items: [],
            nextCursor: null,
            unreadMentionCount: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (pathname.endsWith("/annotations/inbox/mark-read")) {
        return new Response(
          JSON.stringify({ markedCount: 1, unreadMentionCount: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch,
    async () => {
      const svc = new HttpAnnotationService("http://localhost/api/v1");
      const list = await svc.listThreads("doc-1", "zh-CN", "open");
      assert.equal(list.openCount, 1);

      const created = await svc.createThread(
        "doc-1",
        {
          locale: "zh-CN",
          anchor: mockThread().anchor,
          body: "新建批注",
          mentionedUserIds: ["u-2"],
        },
        "idem-thread-1",
      );
      assert.equal(created.etag, '"at_01-header"');

      await svc.getThread("doc-1", "at_01");
      await svc.createComment(
        "doc-1",
        "at_01",
        { body: "回复内容" },
        "idem-comment-1",
      );
      const updatedComment = await svc.updateComment(
        "doc-1",
        "at_01",
        "ac_02",
        { body: "修改后的回复" },
        '"ac_02-v1"',
      );
      assert.equal(updatedComment.etag, '"ac_02-v2"');

      await svc.resolveThread("doc-1", "at_01", '"at_01-v1"');
      await svc.reopenThread("doc-1", "at_01", '"at_01-v2"');
      await svc.deleteComment("doc-1", "at_01", "ac_02", '"ac_02-v2"');
      await svc.deleteThread("doc-1", "at_01", '"at_01-v3"');

      const candidates = await svc.listMentionCandidates("doc-1", {
        q: "siqi",
        limit: 10,
      });
      assert.equal(candidates.items[0]?.userId, "u-2");

      // P2-T120: a bare "@" produces an empty query; the frozen contract
      // declares `q` with minLength 1, so `q=` must never reach Core.
      const beforeBareMention = requests.length;
      await svc.listMentionCandidates("doc-1", { q: "", limit: 10 });
      const bareRequest = requests[beforeBareMention];
      assert.ok(bareRequest, "empty-query candidate request issued");
      assert.ok(
        !new URL(bareRequest.url).searchParams.has("q"),
        `empty q must be omitted: ${bareRequest.url}`,
      );

      const inbox = await svc.listProjectInbox("proj-1", {
        scope: "mentioned",
        unreadOnly: true,
      });
      assert.equal(inbox.unreadMentionCount, 0);

      const readRes = await svc.markProjectInboxRead("proj-1", {
        markAll: true,
      });
      assert.equal(readRes.markedCount, 1);

      assert.equal(requests.length, 13);
      assert.equal(
        requests[1]?.headers.get("Idempotency-Key"),
        "idem-thread-1",
      );
      assert.equal(
        requests[3]?.headers.get("Idempotency-Key"),
        "idem-comment-1",
      );
      assert.equal(requests[4]?.headers.get("If-Match"), '"ac_02-v1"');
      assert.equal(requests[5]?.headers.get("If-Match"), '"at_01-v1"');
    },
  );

  // Problem error mapping
  await withMockFetch(
    (async () =>
      new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:annotation-mention-forbidden",
          title: "Forbidden mention",
          status: 422,
          code: "ANNOTATION_MENTION_FORBIDDEN",
          traceId: "tr-1",
          forbiddenUserIds: ["u-bad"],
        }),
        {
          status: 422,
          headers: { "Content-Type": "application/problem+json" },
        },
      )) as typeof fetch,
    async () => {
      const svc = new HttpAnnotationService("http://localhost/api/v1");
      await assert.rejects(
        () =>
          svc.createThread("doc-1", {
            locale: "zh-CN",
            anchor: mockThread().anchor,
            body: "Hi @bad",
            mentionedUserIds: ["u-bad"],
          }),
        (err: unknown) => {
          assert.ok(err instanceof AnnotationServiceError);
          assert.equal(err.status, 422);
          assert.equal(err.code, "ANNOTATION_MENTION_FORBIDDEN");
          assert.deepEqual(err.forbiddenUserIds, ["u-bad"]);
          return true;
        },
      );
    },
  );

  assert.match(
    describeAnnotationProblem(409, {
      type: "urn:docfabric:problem:annotation-root-comment-undeletable",
      title: "Root",
      status: 409,
      code: "ANNOTATION_ROOT_COMMENT_UNDELETABLE",
      traceId: "t",
    }),
    /主评不可单独删除/,
  );
  assert.match(
    describeAnnotationProblem(409, {
      type: "urn:docfabric:problem:archived",
      title: "Archived",
      status: 409,
      code: "ARCHIVED",
      traceId: "t",
    }),
    /归档/,
  );
  assert.match(
    describeAnnotationProblem(412, {
      type: "urn:docfabric:problem:resource-conflict",
      title: "Conflict",
      status: 412,
      code: "RESOURCE_CONFLICT",
      traceId: "t",
    }),
    /412/,
  );
  assert.match(describeAnnotationProblem(428), /If-Match/);
  assert.match(describeAnnotationProblem(403), /无权/);
  assert.match(describeAnnotationProblem(401), /重新登录/);
});

test("FixtureAnnotationService: enforces (documentId, locale) isolation, viewer permissions, archived 409, If-Match 412, and root delete 409", async () => {
  const viewerSvc = new FixtureAnnotationService({
    currentUser: {
      userId: "usr-viewer",
      displayName: "张观察",
      username: "viewer.zhang",
    },
    role: "viewer",
    forbiddenMentionUserIds: ["usr-outsider"],
  });

  // (documentId, locale) isolation
  const zhList = await viewerSvc.listThreads("doc-1", "zh-CN", "all");
  const enList = await viewerSvc.listThreads("doc-1", "en-US", "all");
  assert.ok(zhList.items.length >= 3);
  assert.equal(enList.items.length, 0);

  // Viewer cannot resolve/reopen/delete foreign thread
  const foreignThread = zhList.items.find(
    (t) => t.createdBy?.userId !== "usr-viewer",
  )!;
  assert.equal(foreignThread.canResolve, false);
  assert.equal(foreignThread.canReopen, false);
  assert.equal(foreignThread.canDelete, false);

  await assert.rejects(
    () => viewerSvc.resolveThread("doc-1", foreignThread.threadId),
    (err: unknown) =>
      err instanceof AnnotationServiceError && err.status === 403,
  );
  await assert.rejects(
    () => viewerSvc.deleteThread("doc-1", foreignThread.threadId),
    (err: unknown) =>
      err instanceof AnnotationServiceError && err.status === 403,
  );

  // Viewer CAN reply to foreign thread and create + manage OWN thread
  const reply = await viewerSvc.createComment("doc-1", foreignThread.threadId, {
    body: "查看者补充说明",
  });
  assert.equal(reply.value.canEdit, true);
  assert.equal(reply.value.canDelete, true);

  // Root comment cannot be deleted directly (409 ANNOTATION_ROOT_COMMENT_UNDELETABLE)
  await assert.rejects(
    () =>
      viewerSvc.deleteComment(
        "doc-1",
        foreignThread.threadId,
        foreignThread.comments[0].commentId,
      ),
    (err: unknown) =>
      err instanceof AnnotationServiceError &&
      err.status === 409 &&
      err.code === "ANNOTATION_ROOT_COMMENT_UNDELETABLE",
  );

  // Viewer creates own thread -> can resolve/reopen/delete it
  const ownCreated = await viewerSvc.createThread(
    "doc-1",
    {
      locale: "en-US",
      anchor: {
        kind: "block",
        blockId: "b-en",
        blockType: "codeBlock",
        excerpt: "npm test",
      },
      body: "English variant note @siqi.chen",
      mentionedUserIds: ["usr-chen"],
    },
    "viewer-create-1",
  );
  assert.equal(ownCreated.value.canResolve, true);
  assert.equal(ownCreated.value.canDelete, true);

  // Idempotency replay
  const replayed = await viewerSvc.createThread(
    "doc-1",
    {
      locale: "en-US",
      anchor: ownCreated.value.anchor,
      body: "English variant note @siqi.chen",
      mentionedUserIds: ["usr-chen"],
    },
    "viewer-create-1",
  );
  assert.equal(replayed.value.threadId, ownCreated.value.threadId);

  // Forbidden @mention rejected with 422 ANNOTATION_MENTION_FORBIDDEN
  await assert.rejects(
    () =>
      viewerSvc.createComment("doc-1", ownCreated.value.threadId, {
        body: "@outsider",
        mentionedUserIds: ["usr-outsider"],
      }),
    (err: unknown) =>
      err instanceof AnnotationServiceError &&
      err.status === 422 &&
      err.code === "ANNOTATION_MENTION_FORBIDDEN" &&
      err.forbiddenUserIds?.includes("usr-outsider"),
  );

  // Stale If-Match rejected with 412
  await assert.rejects(
    () =>
      viewerSvc.updateComment(
        "doc-1",
        ownCreated.value.threadId,
        ownCreated.value.comments[0].commentId,
        { body: "updated" },
        '"stale-etag"',
      ),
    (err: unknown) =>
      err instanceof AnnotationServiceError && err.status === 412,
  );

  const resolvedOwn = await viewerSvc.resolveThread(
    "doc-1",
    ownCreated.value.threadId,
    ownCreated.etag,
  );
  assert.equal(resolvedOwn.value.status, "resolved");

  // Archived state freezes writes with 409 ARCHIVED, while inbox mark-read stays allowed
  viewerSvc.setArchived(true);
  await assert.rejects(
    () =>
      viewerSvc.createComment("doc-1", ownCreated.value.threadId, {
        body: "blocked in archive",
      }),
    (err: unknown) =>
      err instanceof AnnotationServiceError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );
  const inboxRes = await viewerSvc.markProjectInboxRead("project-airplm", {
    markAll: true,
  });
  assert.equal(inboxRes.unreadMentionCount, 0);
});

test("annotationMentionModel: @query detection, mention reconciliation (max 20), safe pure-text segmentation, and thread sorting", () => {
  assert.deepEqual(detectActiveMentionQuery("请核对 @siq", 8), {
    start: 4,
    end: 8,
    query: "siq",
  });
  assert.equal(detectActiveMentionQuery("user@example.com", 16), null);
  assert.equal(detectActiveMentionQuery("你好 @alice\n下一行", 13), null);

  const applied = applyMentionCandidate(
    "请核对 @siq",
    { start: 4, end: 8 },
    { userId: "usr-chen", displayName: "陈思琪", username: "siqi.chen" },
  );
  assert.equal(applied.nextText, "请核对 @siqi.chen ");

  const map = new Map([
    [
      "usr-chen",
      { userId: "usr-chen", displayName: "陈思琪", username: "siqi.chen" },
    ],
    [
      "usr-lin",
      { userId: "usr-lin", displayName: "林致远", username: "zhiyuan.lin" },
    ],
  ]);
  assert.deepEqual(reconcileMentionedUserIds("请核对 @siqi.chen ", map), [
    "usr-chen",
  ]);
  assert.deepEqual(reconcileMentionedUserIds("删除了提及", map), []);

  // Max 20 cap enforced
  const manyMap = new Map(
    Array.from({ length: 25 }, (_, i) => [
      `u-${i}`,
      { userId: `u-${i}`, displayName: `User ${i}`, username: `u${i}` },
    ]),
  );
  const manyBody = Array.from({ length: 25 }, (_, i) => `@u${i}`).join(" ");
  assert.equal(reconcileMentionedUserIds(manyBody, manyMap).length, 20);

  // Safe pure-text splitting with HTML-like payload & valid mentions
  const segments = segmentAnnotationCommentBody(
    "检查 <script>alert(1)</script> 并请 @siqi.chen 确认",
    [
      {
        userId: "usr-chen",
        displayName: "陈思琪",
        username: "siqi.chen",
        readAt: null,
      },
    ],
  );
  assert.deepEqual(
    segments.map((s) => [s.kind, s.text]),
    [
      ["text", "检查 <script>alert(1)</script> 并请 "],
      ["mention", "@siqi.chen"],
      ["text", " 确认"],
    ],
  );

  // Anchor quote & context formatting
  assert.deepEqual(
    formatAnnotationAnchorQuote({
      kind: "block",
      blockId: "b-1",
      blockType: "codeBlock",
      excerpt: "GET /api/v1",
    }),
    { kindLabel: "整块批注 · 代码块", quote: "GET /api/v1" },
  );
  assert.equal(
    formatAnnotationContextLabel({ source: "revision", revisionNumber: 24 }),
    "发起于修订 #24",
  );
  assert.equal(
    formatAnnotationContextLabel({
      source: "working_copy",
      revisionNumber: null,
    }),
    "发起于当前草稿",
  );
});

test("reviewAnnotationAnchor & thread ordering: resolves revision anchors vs detached WorkingCopy anchors", async () => {
  const viewerSvc = new FixtureAnnotationService({
    currentUser: {
      userId: "usr-viewer",
      displayName: "张观察",
      username: "viewer.zhang",
    },
    role: "viewer",
  });
  const all = await viewerSvc.listThreads("doc-1", "zh-CN", "all");

  const editorSvc = new FixtureEditorService("review");
  await editorSvc.load("doc-1", "zh-CN");
  const rev24 = await editorSvc.getRevision("doc-1", "zh-CN", 24);
  assert(rev24);

  const reviewPmDoc = buildReviewProseMirrorDoc(rev24.body);
  assert(reviewPmDoc, "Review body must build ProseMirror doc");
  const resolvedInRev24 = resolveReviewAnnotationAnchors(
    reviewPmDoc,
    all.items,
  );
  const revThread = resolvedInRev24.find((r) => r.threadId === "at_fx_03");
  const wcOnlyThread = resolvedInRev24.find((r) => r.threadId === "at_fx_01");
  assert.equal(revThread?.resolvedState, "anchored");
  assert.equal(wcOnlyThread?.resolvedState, "detached");

  const ordered = orderAndFilterAnnotationThreads(
    all.items,
    resolvedInRev24,
    "open",
  );
  assert.equal(ordered.anchored.length, 1);
  assert.equal(ordered.anchored[0]?.thread.threadId, "at_fx_03");
  assert.ok(ordered.detached.length >= 2);
  assert.ok(ordered.openCount >= 3);
  assert.equal(ordered.resolvedCount, 1);
});

test("EditorSession draft dirty state and WorkingCopy ETag remain untouched by annotation lifecycle", async () => {
  const editorSvc = new FixtureEditorService();
  const snapshot = await editorSvc.load("doc-1", "zh-CN");
  const session = new EditorSession(editorSvc, snapshot);
  const initialEtag = session.snapshot.draft.etag;
  assert.equal(session.dirty, false);

  const annSvc = new FixtureAnnotationService();
  const created = await annSvc.createThread("doc-1", {
    locale: "zh-CN",
    anchor: {
      kind: "text_range",
      startBlockId: "editor-description",
      endBlockId: "editor-description",
      exactText: "知识空间",
      prefix: "",
      suffix: "",
      startOffset: 10,
      endOffset: 14,
    },
    body: "不修改正文也不改 ETag",
  });
  await annSvc.createComment("doc-1", created.value.threadId, {
    body: "追加回复",
  });
  const latest = await annSvc.getThread("doc-1", created.value.threadId);
  await annSvc.resolveThread("doc-1", created.value.threadId, latest.etag);

  assert.equal(session.dirty, false);
  assert.equal(session.snapshot.draft.etag, initialEtag);

  // Also when draft IS dirty, annotation writes must not reset dirty or mutate ETag
  session.change("本地未保存标题修改", session.content());
  assert.equal(session.dirty, true);
  await annSvc.reopenThread("doc-1", created.value.threadId);
  assert.equal(session.dirty, true);
  assert.equal(session.snapshot.draft.etag, initialEtag);
});

test("P2-T118 UI & integration contracts: safe rendering, Viewer/archive gating, P2-E21 layout, review prompt, and zero site/export pollution", () => {
  for (const file of [
    "components/annotations/AnnotationBodyText.tsx",
    "components/annotations/AnnotationMentionTextarea.tsx",
    "components/annotations/AnnotationOverlapPicker.tsx",
    "components/annotations/DocumentAnnotationSidebar.tsx",
  ]) {
    const src = readAdminSrc(file);
    assert.doesNotMatch(
      src,
      /dangerouslySetInnerHTML\s*=/,
      `${file} must never use dangerouslySetInnerHTML`,
    );
  }

  const sidebarSrc = readAdminSrc(
    "components/annotations/DocumentAnnotationSidebar.tsx",
  );
  // P2-E21 container-adaptive inline vs Sheet drawer + focus restoration
  assert.match(
    sidebarSrc,
    /useContainerBreakpoint\(\s*containerRef,\s*INLINE_INSPECTOR_MIN_WIDTH/,
  );
  assert.match(sidebarSrc, /onCloseAutoFocus/);
  assert.match(sidebarSrc, /restoreTriggerFocus/);
  // Segmented tabs & detached handling.
  // P2-T120: the status filter is now an explicit role="tablist"/"tab" group
  // whose aria-controls binds a real role="tabpanel" container (Radix `Tabs`
  // without `TabsContent` emits a dangling aria-controls -> axe critical).
  assert.match(
    sidebarSrc,
    /data-testid=\{`annotation-filter-\$\{tab\.value\}`\}/,
  );
  assert.match(sidebarSrc, /role="tablist"/);
  assert.match(sidebarSrc, /role="tab"/);
  assert.match(sidebarSrc, /aria-controls=\{`\$\{panelId\}-threads`\}/);
  assert.match(sidebarSrc, /role="tabpanel"/);
  assert.match(sidebarSrc, /value: "open"/);
  assert.match(sidebarSrc, /value: "resolved"/);
  assert.match(sidebarSrc, /value: "all"/);
  assert.match(sidebarSrc, /data-testid="annotation-detached-group"/);
  assert.match(sidebarSrc, /data-testid="annotation-detached-badge"/);
  assert.match(sidebarSrc, /原文已变更/);
  // 单条批注卡片：整卡点击命中 + 按线程纵向折叠评论/回复区域。
  assert.match(
    sidebarSrc,
    /onClick=\{\(event\) =>\s*handleThreadCardClick\(event, thread, commentsRegionId\)\s*\}/,
  );
  // 草稿批注卡片未填写内容/未发布时仍支持点击卡片或定位按钮跳转正文。
  assert.match(sidebarSrc, /onFocusDraft\?: \(\) => void/);
  assert.match(sidebarSrc, /onClick=\{handleDraftCardClick\}/);
  assert.match(sidebarSrc, /data-testid="annotation-draft-focus"/);
  assert.match(sidebarSrc, /thread\.status === "resolved"/);
  assert.match(sidebarSrc, /aria-expanded=\{isExpanded\}/);
  assert.match(
    sidebarSrc,
    /data-testid=\{`annotation-thread-toggle-\$\{thread\.threadId\}`\}/,
  );
  assert.match(sidebarSrc, /hidden=\{!isExpanded\}/);
  // Role & root-comment & archive gating
  assert.match(sidebarSrc, /thread\.status === "open" && thread\.canResolve/);
  assert.match(
    sidebarSrc,
    /thread\.status === "resolved" && thread\.canReopen/,
  );
  assert.match(sidebarSrc, /thread\.canDelete/);
  assert.match(sidebarSrc, /!comment\.isRoot && comment\.canDelete/);
  assert.match(sidebarSrc, /data-testid="annotation-archived-banner"/);
  assert.match(sidebarSrc, /基于未保存草稿内容批注时建议保存文档/);

  const mentionTextareaSrc = readAdminSrc(
    "components/annotations/AnnotationMentionTextarea.tsx",
  );
  // P2-T120: the listbox role is conditional - an empty/loading popup renders a
  // status region instead so `aria-required-children` never fires.
  assert.match(
    mentionTextareaSrc,
    /hasSelectableOptions \? "listbox" : "status"/,
  );
  assert.match(mentionTextareaSrc, /role="option"/);
  assert.match(mentionTextareaSrc, /aria-activedescendant/);
  assert.match(mentionTextareaSrc, /aria-haspopup="listbox"/);
  assert.match(mentionTextareaSrc, /role="option"/);
  assert.match(mentionTextareaSrc, /ArrowDown/);
  assert.match(mentionTextareaSrc, /ArrowUp/);
  assert.match(mentionTextareaSrc, /Escape/);
  assert.match(mentionTextareaSrc, /metaKey \|\| e\.ctrlKey/);

  const docEditorSrc = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.match(docEditorSrc, /listThreads\(d\.documentId,\s*d\.locale/);
  assert.match(docEditorSrc, /data-testid="editor-annotations-toggle"/);
  // P2-T126: axe NFKD-normalizes full-width parentheses to ASCII and strips
  // parentheticals from the accessible name, so the old
  // "批注（N 条未解决）" label failed label-content-name-mismatch against the
  // visible "批注 N" text.
  assert.match(docEditorSrc, /`批注 \$\{openAnnotationCount\} 条未解决`/);
  assert.doesNotMatch(
    docEditorSrc,
    /`批注（\$\{openAnnotationCount\} 条未解决）`/,
  );
  assert.match(docEditorSrc, /annotations=\{editorAnnotationsInput\}/);
  // 起草中的批注锚点回传给编辑器，保证侧栏聚焦后正文临时高亮不丢失。
  assert.match(
    docEditorSrc,
    /draftAnnotationAnchor=\{draftAnnotationRequest\?\.anchor \?\? null\}/,
  );
  assert.match(
    docEditorSrc,
    /activeAnnotationThreadId=\{activeAnnotationThreadId\}/,
  );
  assert.match(docEditorSrc, /onRequestCreateAnnotation=/);
  assert.match(docEditorSrc, /onSelectAnnotationThreads=/);
  assert.match(docEditorSrc, /onAnnotationAnchorsResolved=/);
  assert.match(docEditorSrc, /onAnnotationsTextDeleted=/);
  assert.match(docEditorSrc, /onDraftAnnotationTextDeleted=/);
  assert.match(docEditorSrc, /scrollToDraftAnnotation/);
  assert.match(docEditorSrc, /resolvedFocusTimerRef/);
  assert.match(docEditorSrc, /properties\.dismiss\(\)/);

  const reviewAnchorSrc = readAdminSrc(
    "components/editor/reviewAnnotationAnchor.ts",
  );
  assert.match(
    reviewAnchorSrc,
    /const isVisible =\s*item\.status === "open" \|\| isFocusedResolved \|\| isPulse;/,
  );

  const reviewSrc = readAdminSrc("components/editor/RevisionReview.tsx");
  assert.match(reviewSrc, /annotationService/);
  assert.match(reviewSrc, /source:\s*"working_copy"/);
  assert.match(reviewSrc, /source:\s*"revision"/);

  const workbenchSrc = readAdminSrc(
    "components/editor/ContentReviewWorkbench.tsx",
  );
  assert.match(workbenchSrc, /data-testid="review-open-annotations-banner"/);
  assert.match(workbenchSrc, /`批注 \$\{openAnnotationCount\} 条未解决`/);
  assert.doesNotMatch(
    workbenchSrc,
    /`批注（\$\{openAnnotationCount\} 条未解决）`/,
  );
  assert.match(workbenchSrc, /仍可直接批准修订/);
  assert.match(workbenchSrc, /data-testid="review-approve-confirm-dialog"/);
  assert.match(workbenchSrc, /批准操作不会自动解决或关闭这些批注/);
  assert.match(workbenchSrc, /data-testid="review-selection-annotate-btn"/);
  assert.match(workbenchSrc, /resolvedFocusTimerRef/);
  assert.match(workbenchSrc, /onFocusDraft=\{focusDraftReviewAnnotation\}/);

  // Zero pollution in site-renderer and transfer components
  const rendererFiles = fs
    .readdirSync(path.join(repoRoot, "apps/site-renderer/src"), {
      recursive: true,
      encoding: "utf8",
    })
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
  for (const rel of rendererFiles) {
    const content = readRepoFile(path.join("apps/site-renderer/src", rel));
    assert.doesNotMatch(
      content,
      /annotationThreads|document_annotation|DocumentAnnotation/,
      `apps/site-renderer/src/${rel} must remain zero-polluted by annotations`,
    );
  }
});
