import { FixtureAnnotationService } from "../fixtures/services/annotationServiceFixture.ts";
import test from "node:test";
import { loadDemoServices, demoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAnnotationService } from "../services/annotationService.ts";
import {
  ANNOTATION_INBOX_POLL_INTERVAL_MS,
  ANNOTATION_INBOX_SCOPE_TABS,
  ANNOTATION_INBOX_STATUS_OPTIONS,
  buildAnnotationInboxItemHash,
  describeAnnotationInboxEmptyState,
  formatUnreadMentionBadge,
  markInboxItemsReadLocally,
  mergeAnnotationInboxPages,
  parseAnnotationThreadIdFromHash,
} from "../components/annotations/annotationInboxModel.ts";
import { buildSpaceDocHash, parseProjectHash } from "../utils/projectRoutes.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(adminSrcRoot, "../../..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

test("formatUnreadMentionBadge formats <=0, 1..99, and >99 (99+) thresholds", () => {
  assert.equal(formatUnreadMentionBadge(0), "");
  assert.equal(formatUnreadMentionBadge(-3), "");
  assert.equal(formatUnreadMentionBadge(Number.NaN), "");
  assert.equal(formatUnreadMentionBadge(1), "1");
  assert.equal(formatUnreadMentionBadge(99), "99");
  assert.equal(formatUnreadMentionBadge(100), "99+");
  assert.equal(formatUnreadMentionBadge(420), "99+");
});

test("FixtureAnnotationService: inbox scopes, status/unread filters, cursor pagination, and mark-read sync", async () => {
  await loadDemoServices();
  const svc = new FixtureAnnotationService();

  // Default seed has 2 unread mentions across doc-1 (zh-CN) and doc-2 (en-US)
  const mentioned = await svc.listProjectInbox("project-airplm", {
    scope: "mentioned",
    status: "all",
  });
  assert.equal(mentioned.unreadMentionCount, 2);
  assert.equal(mentioned.items.length, 2);
  assert.deepEqual(
    mentioned.items.map((i) => [i.documentId, i.locale, i.spaceId]),
    [
      ["doc-2", "en-US", "space-user-guide"],
      ["doc-1", "zh-CN", "space-user-guide"],
    ],
  );

  // Cursor pagination: limit=1 returns page 1 + nextCursor, then page 2 + null
  const page1 = await svc.listProjectInbox("project-airplm", {
    scope: "mentioned",
    limit: 1,
  });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = await svc.listProjectInbox("project-airplm", {
    scope: "mentioned",
    limit: 1,
    cursor: page1.nextCursor ?? undefined,
  });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.nextCursor, null);
  assert.notEqual(page1.items[0]?.threadId, page2.items[0]?.threadId);

  const merged = mergeAnnotationInboxPages(page1.items, [
    ...page1.items,
    ...page2.items,
  ]);
  assert.equal(merged.length, 2);

  // Participating & all_open scopes + status filtering
  const participating = await svc.listProjectInbox("project-airplm", {
    scope: "participating",
    status: "resolved",
  });
  assert.ok(participating.items.every((i) => i.status === "resolved"));
  assert.ok(participating.items.some((i) => i.threadId === "at_fx_04"));

  const allOpen = await svc.listProjectInbox("project-airplm", {
    scope: "all_open",
  });
  assert.ok(allOpen.items.length >= 4);
  assert.ok(allOpen.items.every((i) => i.status === "open"));

  // Single-thread mark read
  const singleRead = await svc.markProjectInboxRead("project-airplm", {
    threadIds: ["at_fx_01"],
  });
  assert.equal(singleRead.markedCount, 1);
  assert.equal(singleRead.unreadMentionCount, 1);

  const unreadOnlyList = await svc.listProjectInbox("project-airplm", {
    scope: "mentioned",
    unreadOnly: true,
  });
  assert.equal(unreadOnlyList.items.length, 1);
  assert.equal(unreadOnlyList.items[0]?.threadId, "at_fx_05");

  // Project isolation
  const otherProj = await svc.listProjectInbox("project-other", {
    scope: "mentioned",
  });
  assert.equal(otherProj.items.length, 0);
  assert.equal(otherProj.unreadMentionCount, 0);

  // Archived projects still allow marking remaining mentions read
  svc.setArchived(true);
  const allRead = await svc.markProjectInboxRead("project-airplm", {
    markAll: true,
  });
  assert.equal(allRead.markedCount, 1);
  assert.equal(allRead.unreadMentionCount, 0);

  // Shared demo singleton keeps TopBar/Inbox/Editor synchronized
  assert.equal(createAnnotationService(true), demoServices().annotation());
  assert.notEqual(
    createAnnotationService(true),
    createAnnotationService(false),
  );
});

test("annotationInboxModel & projectRoutes: deep-link hash building, parsing, optimistic read updates, and empty states", async () => {
  const svc = new FixtureAnnotationService();
  const inbox = await svc.listProjectInbox("project-airplm", {
    scope: "mentioned",
  });
  const target = inbox.items.find((i) => i.threadId === "at_fx_05");
  assert.ok(target);

  const hash = buildAnnotationInboxItemHash({
    projectId: "project-airplm",
    item: target,
    demo: true,
  });
  assert.equal(
    hash,
    "/projects/project-airplm/spaces/space-user-guide/docs/doc-2?locale=en-US&demo=fixture&annotationThreadId=at_fx_05",
  );
  assert.equal(parseAnnotationThreadIdFromHash(`#${hash}`), "at_fx_05");
  assert.equal(parseAnnotationThreadIdFromHash("#/projects/p1/overview"), null);

  const parsed = parseProjectHash(`#${hash}`);
  assert.equal(parsed.scope, "project");
  assert.equal(parsed.projectKey, "project-airplm");
  assert.equal(parsed.route, "spaces");
  assert.equal(parsed.spaceId, "space-user-guide");
  assert.equal(parsed.documentId, "doc-2");
  assert.equal(parsed.query.get("locale"), "en-US");
  assert.equal(parsed.query.get("annotationThreadId"), "at_fx_05");

  const built = buildSpaceDocHash({
    projectId: "project-airplm",
    spaceId: "space-user-guide",
    documentId: "doc-2",
    locale: "en-US",
    annotationThreadId: "at_fx_05",
  });
  assert.equal(
    built,
    "/projects/project-airplm/spaces/space-user-guide/docs/doc-2?locale=en-US&annotationThreadId=at_fx_05",
  );

  // Optimistic local read updates
  const afterOne = markInboxItemsReadLocally(inbox.items, {
    threadIds: ["at_fx_05"],
  });
  assert.equal(afterOne.find((i) => i.threadId === "at_fx_05")?.unread, false);
  assert.equal(afterOne.find((i) => i.threadId === "at_fx_01")?.unread, true);
  const afterAll = markInboxItemsReadLocally(afterOne, { markAll: true });
  assert.ok(afterAll.every((i) => !i.unread && i.unreadMentionCount === 0));

  // Empty copy variants
  assert.match(
    describeAnnotationInboxEmptyState({
      scope: "mentioned",
      status: "all",
      unreadOnly: true,
    }).title,
    /未读/,
  );
  assert.match(
    describeAnnotationInboxEmptyState({
      scope: "participating",
      status: "all",
      unreadOnly: false,
    }).title,
    /我参与的/,
  );
  assert.match(
    describeAnnotationInboxEmptyState({
      scope: "all_open",
      status: "resolved",
      unreadOnly: false,
    }).description,
    /未解决/,
  );
  assert.equal(ANNOTATION_INBOX_POLL_INTERVAL_MS, 45_000);
});

test("P2-T119 UI & integration contracts: TopBar badge/polling, AnnotationInboxDrawer controls, and cross-doc/locale deep-link editor focus", () => {
  const topBarSrc = readAdminSrc("components/layout/TopBar.tsx");
  assert.doesNotMatch(
    topBarSrc,
    /topbar-annotation-inbox-btn/,
    "TopBar itself must stay org/project neutral; ProjectAppShell injects the project-scoped inbox action",
  );

  const shellSrc = readAdminSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shellSrc, /data-testid="topbar-annotation-inbox-btn"/);
  assert.match(shellSrc, /data-testid="topbar-annotation-inbox-badge"/);
  assert.match(shellSrc, /formatUnreadMentionBadge\(unreadMentionCount\)/);
  assert.match(shellSrc, /ANNOTATION_INBOX_POLL_INTERVAL_MS/);
  assert.match(shellSrc, /ANNOTATION_INBOX_CHANGED_EVENT/);
  assert.match(shellSrc, /addEventListener\("focus",\s*onFocus\)/);
  assert.match(
    shellSrc,
    /addEventListener\("visibilitychange",\s*onVisibilityChange\)/,
  );
  assert.match(shellSrc, /<AnnotationInboxDrawer/);

  const drawerSrc = readAdminSrc(
    "components/annotations/AnnotationInboxDrawer.tsx",
  );
  assert.doesNotMatch(
    drawerSrc,
    /dangerouslySetInnerHTML\s*=/,
    "AnnotationInboxDrawer must never use dangerouslySetInnerHTML",
  );
  assert.match(drawerSrc, /data-testid="annotation-inbox-drawer"/);
  assert.deepEqual(
    ANNOTATION_INBOX_SCOPE_TABS.map((t) => [t.value, t.label]),
    [
      ["mentioned", "@提到我"],
      ["participating", "我参与的"],
      ["all_open", "项目未解决"],
    ],
  );
  assert.deepEqual(
    ANNOTATION_INBOX_STATUS_OPTIONS.map((o) => [o.value, o.label]),
    [
      ["all", "全部"],
      ["open", "未解决"],
      ["resolved", "已解决"],
    ],
  );
  assert.match(
    drawerSrc,
    /data-testid=\{`annotation-inbox-scope-\$\{tab\.value\}`\}/,
  );
  assert.match(
    drawerSrc,
    /data-testid=\{`annotation-inbox-status-\$\{opt\.value\}`\}/,
  );
  assert.match(drawerSrc, /data-testid="annotation-inbox-unread-only"/);
  assert.match(drawerSrc, /data-testid="annotation-inbox-mark-all-read"/);
  assert.match(drawerSrc, /data-testid="annotation-inbox-load-more"/);
  assert.match(drawerSrc, /data-testid="annotation-inbox-loading"/);
  assert.match(drawerSrc, /data-testid="annotation-inbox-error"/);
  assert.match(drawerSrc, /data-testid="annotation-inbox-empty"/);
  assert.match(drawerSrc, /onCloseAutoFocus/);
  assert.match(drawerSrc, /triggerRef\?\.current/);
  assert.match(drawerSrc, /emitAnnotationDeepLink/);

  const deepLinkSrc = readAdminSrc(
    "components/shell/DocumentDeepLinkResolver.tsx",
  );
  assert.match(deepLinkSrc, /extraQuery:\s*query/);
  assert.match(deepLinkSrc, /nextQuery\.delete\("annotationThreadId"\)/);

  const editorSrc = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.match(editorSrc, /parseAnnotationThreadIdFromHash/);
  assert.match(editorSrc, /ANNOTATION_DEEP_LINK_EVENT/);
  assert.match(editorSrc, /fromDeepLink:\s*true/);
  assert.match(editorSrc, /deepLinkFocus=\{sidebarDeepLinkFocus\}/);
  assert.match(editorSrc, /emitAnnotationInboxChanged\(\{\s*projectId\s*\}\)/);

  const sidebarSrc = readAdminSrc(
    "components/annotations/DocumentAnnotationSidebar.tsx",
  );
  assert.match(sidebarSrc, /deepLinkFocus/);
  assert.match(sidebarSrc, /isDetached/);
  assert.match(sidebarSrc, /onOpenAutoFocus/);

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
      /AnnotationInbox|annotationThreadId|unreadMentionCount/,
      `apps/site-renderer/src/${rel} must remain zero-polluted by annotation inbox`,
    );
  }
});
