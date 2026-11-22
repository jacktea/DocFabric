import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEditorHash,
  editorEntryState,
} from "../components/spaces/structureActions.ts";
import { exitPreviewHash, parsePreviewMode } from "../editor/previewMode.ts";
import type { DocumentItem, SpaceItem } from "../types.ts";

const space = (overrides: Partial<SpaceItem> = {}): SpaceItem => ({
  id: "space-user-guide",
  projectId: "project-airplm",
  name: "用户指南",
  lifecycle: "active",
  ...overrides,
});

const doc = (overrides: Partial<DocumentItem> = {}): DocumentItem => ({
  id: "doc-1",
  projectId: "project-airplm",
  spaceId: "space-user-guide",
  spaceName: "用户指南",
  parentNodeId: "folder-admin-guide",
  position: 1,
  ancestorPath: [
    { nodeId: "folder-admin-guide", kind: "folder", title: "管理员指南" },
  ],
  title: "用户与角色权限配置指南",
  summary: "",
  editorialState: "draft",
  revisionText: "基于修订 #17",
  approvedRevision: 17,
  reviewRevision: null,
  variants: [],
  locales: ["zh-CN"],
  applicableVersions: [],
  audience: "Customer",
  audiences: ["Customer"],
  ownerUserId: "user-lf",
  ownerName: "刘芳",
  ownerTeam: "产品知识团队",
  lastUpdated: "12 分钟前",
  lastUpdatedBy: "李文华",
  icon: "article",
  ...overrides,
});

test("P2-T018: fixture navigation builds canonical space doc hash and keeps demo=editor", () => {
  assert.equal(
    buildEditorHash({
      projectId: "project-airplm",
      spaceId: "space-user-guide",
      documentId: "doc-1",
      locale: "zh-CN",
      demo: true,
    }),
    "/projects/project-airplm/spaces/space-user-guide/docs/doc-1?locale=zh-CN&demo=editor",
  );
});

test("P2-T018: real-mode navigation is never polluted with demo=editor", () => {
  const hash = buildEditorHash({
    projectId: "project-airplm",
    spaceId: "space-user-guide",
    documentId: "doc-core-18",
    locale: "zh-CN",
    demo: false,
  });
  assert.equal(
    hash,
    "/projects/project-airplm/spaces/space-user-guide/docs/doc-core-18?locale=zh-CN",
  );
  assert.equal(hash.includes("demo"), false);
});

test("P2-T018: read-only preview navigation requests mode=preview cleanly", () => {
  assert.equal(
    buildEditorHash({
      projectId: "project-airplm",
      spaceId: "space-user-guide",
      documentId: "doc-1",
      locale: "zh-CN",
      demo: true,
      preview: true,
    }),
    "/projects/project-airplm/spaces/space-user-guide/docs/doc-1?locale=zh-CN&demo=editor&mode=preview",
  );
  assert.equal(
    buildEditorHash({
      projectId: "p",
      documentId: "d",
      locale: "en-US",
      demo: false,
      preview: true,
    }),
    "/projects/p/documents/d?locale=en-US&mode=preview",
  );
});

test("P2-T018: navigation encodes identities and falls back to the default locale", () => {
  assert.equal(
    buildEditorHash({
      projectId: "project-x",
      spaceId: "space-1",
      documentId: "doc 1&2",
      locale: "",
    }),
    "/projects/project-x/spaces/space-1/docs/doc%201%262?locale=zh-CN",
  );
  assert.equal(
    buildEditorHash({ projectId: "p", documentId: "d", locale: "zh-CN" }),
    "/projects/p/documents/d?locale=zh-CN",
  );
});

test("P2-T018: the editor entry stays active for editable documents in an active Space", () => {
  assert.deepEqual(editorEntryState(space(), doc()), {
    active: true,
    hint: "",
  });
});

test("P2-T018: an archived document degrades the editor entry to the read-only hint", () => {
  const entry = editorEntryState(space(), doc({ editorialState: "archived" }));
  assert.equal(entry.active, false);
  assert.match(entry.hint, /已归档/);
  assert.match(entry.hint, /只读查看/);
});

test("P2-T018: an archived Space freezes editing while reading stays available", () => {
  const entry = editorEntryState(space({ lifecycle: "archived" }), doc());
  assert.equal(entry.active, false);
  assert.match(entry.hint, /已归档/);
  // The read-only preview has no entry gate of its own: navigation is the
  // reading path and must remain reachable for both archived cases.
  assert.match(
    buildEditorHash({
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      demo: true,
      preview: true,
    }),
    /mode=preview/,
  );
});

test("P2-T018: mode=preview parses exactly and leaves other modes alone", () => {
  assert.equal(
    parsePreviewMode(
      "#/project/airplm/documents?documentId=doc-1&mode=preview",
    ),
    true,
  );
  assert.equal(
    parsePreviewMode(
      "#/project/airplm/documents?mode=preview&documentId=doc-1",
    ),
    true,
  );
  assert.equal(
    parsePreviewMode("#/project/airplm/documents?documentId=doc-1&mode=review"),
    false,
  );
  assert.equal(
    parsePreviewMode("#/project/airplm/documents?documentId=doc-1"),
    false,
  );
  assert.equal(parsePreviewMode("#/project/airplm/documents"), false);
});

test("P2-T018: exiting the preview drops only the mode param and keeps the editor route", () => {
  const hash =
    "#/project/project-airplm/documents?documentId=doc-1&locale=zh-CN&demo=editor&mode=preview&context=col-admin-guide";
  const exited = exitPreviewHash(hash);
  assert.equal(exited.includes("mode=preview"), false);
  assert.match(exited, /documentId=doc-1/);
  assert.match(exited, /locale=zh-CN/);
  assert.match(exited, /demo=editor/);
  assert.match(exited, /context=col-admin-guide/);
  assert.equal(parsePreviewMode(exited), false);
});

test("P2-T018: exiting handles a leading mode param and an empty remaining query", () => {
  assert.equal(
    exitPreviewHash("#/project/airplm/documents?mode=preview"),
    "#/project/airplm/documents",
  );
  assert.equal(
    exitPreviewHash("#/project/airplm/documents?mode=preview&documentId=d"),
    "#/project/airplm/documents?documentId=d",
  );
  assert.equal(
    exitPreviewHash("#/project/airplm/documents"),
    "#/project/airplm/documents",
  );
});
