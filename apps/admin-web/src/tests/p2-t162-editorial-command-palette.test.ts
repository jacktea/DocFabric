import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import type * as CommandPaletteModule from "../components/shell/CommandPalette.tsx";
import type * as DocumentToolbarModule from "../components/documents/DocumentToolbar.tsx";
import { loadDemoServices } from "../services/demoServices.ts";
import {
  HttpEditorService,
  EditorError,
  type EditorialReviewerCandidateList,
} from "../services/editorService.ts";
import {
  HttpProjectAdminService,
  describeProjectAdminProblem,
  type ProjectEditorialSettings,
} from "../services/projectAdminService.ts";
import { FixtureProjectAdminService } from "../fixtures/services/projectAdminServiceFixture.ts";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import {
  HttpDocumentService,
  adaptCoreDocumentToItem,
} from "../services/documentService.ts";
import { DefaultDocumentService } from "../fixtures/services/documentServiceFixture.ts";
import { DefaultProjectService } from "../fixtures/services/projectServiceFixture.ts";
import type {
  CoreDocument,
  CoreSpaceIdentity,
} from "../services/coreApiTypes.ts";
import {
  DEFAULT_REJECTION_TEMPLATES,
  MAX_REJECTION_TEMPLATES,
  createRejectionTemplate,
  defaultRejectionTemplatesForProject,
  isEditorialSettingsDirty,
  resolveRejectionTemplateOptions,
  validateRejectionTemplates,
} from "../components/settings/editorialSettingsModel.ts";
import {
  buildCommandQuickActions,
  commandPaletteOptionId,
  commandPaletteShortcutAction,
  commandPaletteShortcutLabels,
  isCommandPaletteEditableTarget,
  moveCommandPaletteActiveIndex,
  COMMAND_PALETTE_SEARCH_DEBOUNCE_MS,
} from "../components/shell/commandPaletteModel.ts";

const adminSrcRoot = path.resolve(import.meta.dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type":
        status >= 400 ? "application/problem+json" : "application/json",
      ...headers,
    },
  });
}

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: "space-1",
  role: "administrator" as const,
};

const SPACE: CoreSpaceIdentity = {
  spaceId: "space-1",
  projectId: "project-airplm",
  name: "用户指南",
  lifecycle: "active",
  authorization: AUTH,
};

function coreDoc(overrides: Partial<CoreDocument> = {}): CoreDocument {
  return {
    documentId: "doc-1",
    projectId: "project-airplm",
    spaceId: "space-1",
    ownerUserId: "user-admin",
    parentNodeId: null,
    position: 1,
    ancestorPath: [],
    variants: [
      {
        locale: "zh-CN",
        title: "文档",
        editorialState: "in_review",
        approvedRevision: null,
        reviewRevision: 1,
        audience: "Internal",
        assignedReviewerUserId: "user-admin",
        assignedReviewerDisplayName: "李文华",
        assignedAt: "2026-12-20T00:00:00Z",
        unresolvedAnnotationCount: 2,
      },
    ],
    totalUnresolvedAnnotationCount: 2,
    authorization: AUTH,
    ...overrides,
  };
}

test("P2-T162 editorial settings model: defaults, validation, max 20, dirty detection and return fallback", () => {
  assert.equal(DEFAULT_REJECTION_TEMPLATES.length, 4);
  assert.equal(MAX_REJECTION_TEMPLATES, 20);
  const defaults = defaultRejectionTemplatesForProject();
  assert.equal(defaults.length, 4);
  assert.ok(defaults.every((item) => item.id.startsWith("rej_")));
  assert.deepEqual(resolveRejectionTemplateOptions([]), defaults);
  assert.deepEqual(
    resolveRejectionTemplateOptions([
      { id: "rej_custom", title: "自定义", body: "请补充细节" },
    ]),
    [{ id: "rej_custom", title: "自定义", body: "请补充细节" }],
  );

  const created = createRejectionTemplate();
  assert.match(created.id, /^rej_[A-Za-z0-9_-]+$/);
  assert.equal(created.title, "");
  assert.equal(created.body, "");

  const valid = validateRejectionTemplates([
    { id: "rej_1", title: " 标题 ", body: " 正文 " },
  ]);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.normalized, [
    { id: "rej_1", title: "标题", body: "正文" },
  ]);

  assert.equal(
    validateRejectionTemplates([{ id: "rej_1", title: " ", body: "x" }]).ok,
    false,
  );
  assert.equal(
    validateRejectionTemplates([
      { id: "rej_1", title: "a", body: "x" },
      { id: "rej_1", title: "b", body: "y" },
    ]).ok,
    false,
  );
  assert.equal(
    validateRejectionTemplates([
      { id: "rej_1", title: "a".repeat(61), body: "x" },
    ]).ok,
    false,
  );
  assert.equal(
    validateRejectionTemplates([
      { id: "rej_1", title: "a", body: "x".repeat(1001) },
    ]).ok,
    false,
  );
  const tooMany = Array.from({ length: 21 }, (_, index) => ({
    id: `rej_${index}`,
    title: `模板 ${index}`,
    body: "正文",
  }));
  assert.equal(validateRejectionTemplates(tooMany).ok, false);
  assert.equal(
    isEditorialSettingsDirty(
      {
        unresolvedAnnotationPolicy: "warn",
        rejectionTemplates: [{ id: "rej_1", title: "标题", body: "正文" }],
      },
      {
        unresolvedAnnotationPolicy: "warn",
        rejectionTemplates: [{ id: "rej_1", title: "标题", body: "正文" }],
      },
    ),
    false,
  );
  assert.equal(
    isEditorialSettingsDirty(
      { unresolvedAnnotationPolicy: "warn", rejectionTemplates: [] },
      { unresolvedAnnotationPolicy: "block", rejectionTemplates: [] },
    ),
    true,
  );
});

test("P2-T162 FixtureProjectAdminService editorial settings: defaults, strong concurrency, validation, role and archive gates", async () => {
  const admin = new FixtureProjectAdminService();
  const initial = await admin.getProjectEditorialSettings("project-airplm");
  assert.equal(initial.value.unresolvedAnnotationPolicy, "warn");
  assert.deepEqual(initial.value.rejectionTemplates, []);
  assert.ok(initial.etag.length > 2);
  const repeat = await admin.getProjectEditorialSettings("project-airplm");
  assert.equal(repeat.etag, initial.etag);

  const input = {
    unresolvedAnnotationPolicy: "warn" as const,
    rejectionTemplates: [
      { id: "rej_1", title: " Needs revision ", body: " Please clarify. " },
    ],
  };
  await assert.rejects(
    () => admin.updateProjectEditorialSettings("project-airplm", input, ""),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 428 && err.code === "PRECONDITION_REQUIRED",
  );
  await assert.rejects(
    () =>
      admin.updateProjectEditorialSettings(
        "project-airplm",
        { ...input, unresolvedAnnotationPolicy: "bad" as never },
        initial.etag,
      ),
    (err: Error & { status?: number }) => err.status === 422,
  );
  await assert.rejects(
    () =>
      admin.updateProjectEditorialSettings(
        "project-airplm",
        {
          unresolvedAnnotationPolicy: "warn",
          rejectionTemplates: Array.from({ length: 21 }, (_, i) => ({
            id: `rej_${i}`,
            title: `T${i}`,
            body: "B",
          })),
        },
        initial.etag,
      ),
    (err: Error & { status?: number }) => err.status === 422,
  );
  admin.setActorRole("editor");
  await assert.rejects(
    () =>
      admin.updateProjectEditorialSettings(
        "project-airplm",
        input,
        initial.etag,
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 403 && err.code === "FORBIDDEN",
  );
  admin.setActorRole("administrator");
  const updated = await admin.updateProjectEditorialSettings(
    "project-airplm",
    input,
    initial.etag,
  );
  assert.notEqual(updated.etag, initial.etag);
  assert.deepEqual(updated.value.rejectionTemplates, [
    { id: "rej_1", title: "Needs revision", body: "Please clarify." },
  ]);
  const same = await admin.updateProjectEditorialSettings(
    "project-airplm",
    {
      unresolvedAnnotationPolicy: "warn",
      rejectionTemplates: [
        { id: "rej_1", title: "Needs revision", body: "Please clarify." },
      ],
    },
    updated.etag,
  );
  assert.equal(same.etag, updated.etag);
  const blocked = await admin.updateProjectEditorialSettings(
    "project-airplm",
    { unresolvedAnnotationPolicy: "block", rejectionTemplates: [] },
    updated.etag,
  );
  assert.equal(blocked.value.unresolvedAnnotationPolicy, "block");
  await admin.archiveProject("project-airplm", "idem-archive");
  await assert.rejects(
    () =>
      admin.updateProjectEditorialSettings(
        "project-airplm",
        { unresolvedAnnotationPolicy: "warn", rejectionTemplates: [] },
        blocked.etag,
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 409 && err.code === "ARCHIVED",
  );
});

test("P2-T162 HttpProjectAdminService editorial settings wire contract and HttpEditorService reviewer endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  const settings: ProjectEditorialSettings = {
    projectId: "project-airplm",
    unresolvedAnnotationPolicy: "warn",
    rejectionTemplates: [
      { id: "rej_1", title: "补充依据", body: "请补充依据" },
    ],
    updatedAt: null,
  };
  const editorial = {
    documentId: "doc-1",
    locale: "zh-CN",
    editorialState: "in_review",
    reviewRevision: 2,
    approvedRevision: 1,
    decisions: [],
    assignedReviewerUserId: "user-admin",
    assignedReviewerDisplayName: "李文华",
    assignedAt: "2026-12-20T00:00:00Z",
    unresolvedAnnotationCount: 1,
    unresolvedAnnotationPolicy: "warn",
  };
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const method = (init.method ?? "GET").toUpperCase();
    requests.push({
      url,
      method,
      headers,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.endsWith("/projects/project-airplm/editorial-settings")) {
      if (method === "GET") {
        return jsonResponse(settings, 200, { ETag: '"ed-1"' });
      }
      if (method === "PUT") {
        return jsonResponse(
          { ...settings, unresolvedAnnotationPolicy: "block" },
          200,
          { ETag: '"ed-2"' },
        );
      }
    }
    if (url.includes("/documents/doc-1/editorial/reviewer-candidates")) {
      const response: EditorialReviewerCandidateList = {
        items: [
          {
            userId: "user-admin",
            displayName: "李文华",
            username: "liwenhua",
          },
        ],
        nextCursor: null,
      };
      return jsonResponse(response, 200);
    }
    if (
      url.includes("/documents/doc-1/editorial/reviewer?locale=zh-CN") &&
      method === "PUT"
    ) {
      return jsonResponse(editorial, 200, { ETag: '"ed-3"' });
    }
    if (url.includes("/documents/doc-1/editorial?locale=zh-CN")) {
      return jsonResponse(
        {
          type: "urn:docfabric:problem:unresolved-annotations-block-approval",
          title: "Unresolved annotations block approval",
          status: 409,
          code: "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL",
          traceId: "trace-1",
          unresolvedCount: 3,
        },
        409,
      );
    }
    return jsonResponse({ code: "NOT_FOUND" }, 404);
  }) as typeof fetch;

  try {
    const projectAdmin = new HttpProjectAdminService(
      "https://core.example/api/v1",
    );
    const loaded =
      await projectAdmin.getProjectEditorialSettings("project-airplm");
    assert.equal(loaded.etag, '"ed-1"');
    assert.equal(loaded.value.unresolvedAnnotationPolicy, "warn");
    const saved = await projectAdmin.updateProjectEditorialSettings(
      "project-airplm",
      { unresolvedAnnotationPolicy: "block", rejectionTemplates: [] },
      '"ed-1"',
    );
    assert.equal(saved.etag, '"ed-2"');
    const put = requests.find(
      (item) =>
        item.method === "PUT" &&
        item.url.endsWith("/projects/project-airplm/editorial-settings"),
    );
    assert.equal(put?.headers["if-match"], '"ed-1"');
    assert.deepEqual(put?.body, {
      unresolvedAnnotationPolicy: "block",
      rejectionTemplates: [],
    });

    const editor = new HttpEditorService("https://core.example/api/v1");
    const candidates = await editor.listEditorialReviewerCandidates("doc-1", {
      q: "李",
      limit: 20,
      cursor: "cur",
    });
    assert.equal(candidates.items[0]?.userId, "user-admin");
    const candidatesReq = requests.find((item) =>
      item.url.includes("/editorial/reviewer-candidates"),
    );
    const candidateQuery = new URL(candidatesReq!.url).searchParams;
    assert.equal(candidateQuery.get("q"), "李");
    assert.equal(candidateQuery.get("limit"), "20");
    assert.equal(candidateQuery.get("cursor"), "cur");

    const assigned = await editor.assignEditorialReviewer(
      "doc-1",
      "zh-CN",
      { reviewerUserId: "user-admin" },
      '"ed-1"',
      "assign-key-1",
    );
    assert.equal(assigned.etag, '"ed-3"');
    assert.equal(assigned.value.assignedReviewerDisplayName, "李文华");
    const assignReq = requests.find((item) =>
      item.url.includes("/editorial/reviewer?locale=zh-CN"),
    );
    assert.equal(assignReq?.method, "PUT");
    assert.equal(assignReq?.headers["if-match"], '"ed-1"');
    assert.equal(assignReq?.headers["idempotency-key"], "assign-key-1");
    assert.deepEqual(assignReq?.body, { reviewerUserId: "user-admin" });

    const sessionService = editor;
    await assert.rejects(
      () =>
        sessionService.decide(
          "doc-1",
          "zh-CN",
          {
            action: "approve",
            revision: 2,
            expectedApprovedRevision: 1,
          },
          '"ed-1"',
          "approve-1",
        ),
      (err: unknown) =>
        err instanceof EditorError &&
        err.status === 409 &&
        err.code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL" &&
        /3/.test(err.message),
    );
    assert.match(
      describeProjectAdminProblem(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/rejectionTemplates/0/title" }],
      }),
      /20/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T162 FixtureEditorService reviewer assignment, submit reviewer, candidates and block approval policy", async () => {
  const service = new FixtureEditorService("review");
  const snapshot = await service.load("doc-1", "zh-CN");
  const session = new EditorSession(service, snapshot);
  assert.equal(session.isInReview, true);
  const initialEtag = session.snapshot.editorial.etag;
  assert.equal(
    session.snapshot.editorial.value.assignedReviewerUserId,
    "user-reviewer",
  );

  const list = await service.listEditorialReviewerCandidates("doc-1", {
    q: "李",
  });
  assert.equal(list.items.length, 2);
  assert.ok(list.items.every((item) => item.displayName.includes("李")));

  await assert.rejects(
    () => session.assignReviewer("user-viewer"),
    (err: unknown) => err instanceof EditorError && err.status === 422,
  );
  await session.assignReviewer("user-admin");
  assert.equal(
    session.snapshot.editorial.value.assignedReviewerUserId,
    "user-admin",
  );
  assert.equal(
    session.snapshot.editorial.value.assignedReviewerDisplayName,
    "李文华",
  );
  assert.notEqual(session.snapshot.editorial.etag, initialEtag);
  assert.equal(
    session.decisions[session.decisions.length - 1]?.action,
    "assign_reviewer",
  );
  const noopEtag = session.snapshot.editorial.etag;
  await session.assignReviewer("user-admin");
  assert.equal(session.snapshot.editorial.etag, noopEtag);
  await session.assignReviewer(null);
  assert.equal(session.snapshot.editorial.value.assignedReviewerUserId, null);

  const blockService = new FixtureEditorService("review_block_annotations");
  const blockSnapshot = await blockService.load("doc-2", "zh-CN");
  assert.equal(blockSnapshot.editorial.value.editorialState, "in_review");
  assert.equal(
    blockSnapshot.editorial.value.unresolvedAnnotationPolicy,
    "block",
  );
  assert.equal(blockSnapshot.editorial.value.unresolvedAnnotationCount, 1);
  const blockSession = new EditorSession(blockService, blockSnapshot);
  await assert.rejects(
    () => blockSession.approve("尝试批准"),
    (err: unknown) =>
      err instanceof EditorError &&
      err.status === 409 &&
      err.code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL" &&
      /1/.test(err.message),
  );
  assert.equal(blockSession.conflict, false);
  assert.equal(blockSession.blocked, false);
  assert.equal(
    blockSession.snapshot.editorial.value.editorialState,
    "in_review",
  );
  assert.equal(blockSession.canApprove, true);

  const submitService = new FixtureEditorService("");
  const submitSnapshot = await submitService.load("doc-1", "zh-CN");
  const submitSession = new EditorSession(submitService, submitSnapshot);
  await submitSession.submit("user-admin");
  assert.equal(
    submitSession.snapshot.editorial.value.editorialState,
    "in_review",
  );
  assert.equal(
    submitSession.snapshot.editorial.value.assignedReviewerUserId,
    "user-admin",
  );
  assert.equal(
    submitSession.decisions[submitSession.decisions.length - 1]?.reviewerUserId,
    "user-admin",
  );
});

test("P2-T162 document ledger service filters, ProjectCounts real fixture counts, adapter fields and toolbar review filters", async () => {
  const originalFetch = globalThis.fetch;
  const calls: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url);
    if (url.pathname === "/api/v1/projects/project-airplm") {
      return jsonResponse({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: AUTH,
      });
    }
    if (url.pathname === "/api/v1/projects/project-airplm/documents") {
      return jsonResponse({ items: [coreDoc()], nextCursor: null, total: 1 });
    }
    if (url.pathname === "/api/v1/projects/project-airplm/spaces") {
      return jsonResponse({ items: [], nextCursor: null });
    }
    return jsonResponse({ code: "NOT_FOUND" }, 404);
  }) as typeof fetch;
  try {
    const http = new HttpDocumentService("https://core.example/api/v1");
    const filtered = await http.listDocumentsPage("project-airplm", {
      view: "assigned_to_me",
      hasOpenAnnotations: true,
      locale: "zh-CN",
      limit: 20,
    });
    const doc = filtered.documents[0];
    assert.equal(doc?.variants[0]?.assignedReviewerUserId, "user-admin");
    assert.equal(doc?.variants[0]?.unresolvedAnnotationCount, 2);
    assert.equal(doc?.totalUnresolvedAnnotationCount, 2);
    const listUrl = calls.find(
      (url) => url.pathname === "/api/v1/projects/project-airplm/documents",
    )!;
    assert.equal(listUrl.searchParams.get("assignedReviewerUserId"), "me");
    assert.equal(listUrl.searchParams.get("hasOpenAnnotations"), "true");
    assert.equal(listUrl.searchParams.get("locale"), "zh-CN");

    calls.length = 0;
    await http.listDocumentsPage("project-airplm", { view: "owned_by_me" });
    const ownedUrl = calls.find(
      (url) => url.pathname === "/api/v1/projects/project-airplm/documents",
    )!;
    assert.equal(ownedUrl.searchParams.get("ownerUserId"), "user-admin");

    calls.length = 0;
    await http.listDocumentsPage("project-airplm", { view: "in_review" });
    const reviewUrl = calls.find(
      (url) => url.pathname === "/api/v1/projects/project-airplm/documents",
    )!;
    assert.equal(reviewUrl.searchParams.get("editorialState"), "in_review");
  } finally {
    globalThis.fetch = originalFetch;
  }

  const adapted = adaptCoreDocumentToItem(coreDoc(), [SPACE], "zh-CN");
  assert.equal(adapted.totalUnresolvedAnnotationCount, 2);
  assert.equal(adapted.variants[0]?.assignedReviewerDisplayName, "李文华");

  const fixtures = new DefaultDocumentService();
  const assigned = await fixtures.listDocumentsPage("project-airplm", {
    view: "assigned_to_me",
  });
  assert.ok(assigned.documents.some((item) => item.id === "doc-3"));
  const projectService = new DefaultProjectService();
  const counts = await projectService.getProjectCounts("project-airplm");
  assert.equal(counts.documents, 8);
  assert.equal(counts.pendingReviewDocuments, 1);
  assert.equal(counts.assignedToMeDocuments, 1);
  assert.ok((counts.ownedByMeDocuments ?? 0) >= 1);

  const toolbar = documentToolbarMod.buildDocumentFilterToolbarProps({
    spaces: [],
    filters: {
      assignedReviewerUserId: "me",
      hasOpenAnnotations: true,
      view: "assigned_to_me",
    },
    onFilterChange: () => {},
    onResetFilters: () => {},
    reviewFilters: true,
  });
  assert.equal(toolbar.filters?.length, 7);
  const reviewer = toolbar.filters?.find(
    (item) => item.id === "document-filter-reviewer",
  );
  assert.equal(reviewer?.value, "me");
  const annotations = toolbar.filters?.find(
    (item) => item.id === "document-filter-open-annotations",
  );
  assert.equal(annotations?.value, "true");
  assert.equal(toolbar.hasActiveFilters, true);
  const legacy = documentToolbarMod.buildDocumentFilterToolbarProps({
    spaces: [],
    filters: {},
    onFilterChange: () => {},
    onResetFilters: () => {},
  });
  assert.equal(legacy.filters?.length, 5);
});

test("P2-T162 CommandPalette model: shortcut avoidance, cycling, option ids and role/archive action cropping", () => {
  const proseMirror = {
    closest: (selector: string) => (selector === ".ProseMirror" ? {} : null),
  } as unknown as EventTarget & { closest: (selector: string) => unknown };
  const plainButton = {
    tagName: "BUTTON",
    isContentEditable: false,
    getAttribute: () => null,
    closest: () => null,
  } as unknown as EventTarget;
  const inputTarget = {
    tagName: "INPUT",
    isContentEditable: false,
    getAttribute: () => null,
    closest: () => null,
  } as unknown as EventTarget;

  assert.equal(isCommandPaletteEditableTarget(proseMirror), true);
  assert.equal(isCommandPaletteEditableTarget(inputTarget), true);
  assert.equal(isCommandPaletteEditableTarget(plainButton), false);

  // Outside editor Cmd/Ctrl+K opens.
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
      target: plainButton,
    }),
    "open",
  );
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: false,
      ctrlKey: true,
      target: null,
    }),
    "open",
  );
  // Inside ProseMirror/input plain Cmd/Ctrl+K is left to the editor.
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
      target: proseMirror as unknown as EventTarget,
    }),
    "none",
  );
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: false,
      ctrlKey: true,
      target: inputTarget,
    }),
    "none",
  );
  // Cmd/Ctrl+Shift+K opens everywhere including editor surfaces.
  assert.equal(
    commandPaletteShortcutAction({
      key: "K",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      target: proseMirror as unknown as EventTarget,
    }),
    "open",
  );
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
      target: inputTarget,
    }),
    "open",
  );
  // Already prevented events are never hijacked.
  assert.equal(
    commandPaletteShortcutAction({
      key: "k",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
      defaultPrevented: true,
      target: plainButton,
    }),
    "none",
  );

  assert.equal(moveCommandPaletteActiveIndex(0, 1, 3), 1);
  assert.equal(moveCommandPaletteActiveIndex(2, 1, 3), 0);
  assert.equal(moveCommandPaletteActiveIndex(0, -1, 3), 2);
  assert.equal(moveCommandPaletteActiveIndex(-1, 1, 3), 0);
  assert.equal(moveCommandPaletteActiveIndex(0, 1, 0), -1);
  assert.equal(commandPaletteOptionId(2), "command-palette-option-2");
  assert.equal(COMMAND_PALETTE_SEARCH_DEBOUNCE_MS, 200);
  assert.deepEqual(commandPaletteShortcutLabels("MacIntel"), {
    primary: "⌘K",
    editor: "⌘⇧K",
  });
  assert.deepEqual(commandPaletteShortcutLabels("Win32"), {
    primary: "Ctrl+K",
    editor: "Ctrl+Shift+K",
  });

  const activeAll = buildCommandQuickActions({
    archived: false,
    canCreateDocument: true,
    knowledgeAssistantEnabled: true,
  }).map((item) => item.id);
  assert.deepEqual(activeAll, [
    "create_from_template",
    "annotation_inbox",
    "transfer_jobs",
    "knowledge_assistant",
    "theme_toggle",
  ]);
  const archived = buildCommandQuickActions({
    archived: true,
    canCreateDocument: true,
    knowledgeAssistantEnabled: false,
  }).map((item) => item.id);
  assert.ok(!archived.includes("create_from_template"));
  assert.ok(!archived.includes("knowledge_assistant"));
  const viewer = buildCommandQuickActions({
    archived: false,
    canCreateDocument: false,
    knowledgeAssistantEnabled: false,
  }).map((item) => item.id);
  assert.ok(!viewer.includes("create_from_template"));
});

let viteServer: ViteDevServer | null = null;
let commandPaletteMod: typeof CommandPaletteModule;
let documentToolbarMod: typeof DocumentToolbarModule;

before(async () => {
  await loadDemoServices();
  viteServer = await createServer({
    root: path.resolve(adminSrcRoot, ".."),
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  await (
    await viteServer.ssrLoadModule("/src/services/demoServices.ts")
  ).loadDemoServices();
  commandPaletteMod = (await viteServer.ssrLoadModule(
    "/src/components/shell/CommandPalette.tsx",
  )) as typeof CommandPaletteModule;
  documentToolbarMod = (await viteServer.ssrLoadModule(
    "/src/components/documents/DocumentToolbar.tsx",
  )) as typeof DocumentToolbarModule;
});

after(async () => {
  await viteServer?.close();
});

test("P2-T162 CommandPalette SSR renders dialog/listbox/aria-activedescendant and crops archived/viewer actions", () => {
  const baseProject = {
    id: "project-airplm",
    orgId: "org-1",
    code: "AP",
    name: "AirPLM",
    description: "AirPLM 产品文档",
    team: "产品研发部",
    contentCount: 8,
    sitesCount: 0,
    sites: [],
    risksCount: 0,
    membersCount: 5,
    lastVisited: "刚刚",
    lastUpdated: "今天",
    defaultLocale: "zh-CN",
    status: "active" as const,
    role: "administrator" as const,
  };
  const baseProps = {
    open: true,
    onOpen: () => {},
    onClose: () => {},
    project: baseProject,
    projects: [],
    spaces: [
      {
        id: "space-1",
        projectId: "project-airplm",
        name: "用户指南",
        lifecycle: "active" as const,
        role: "editor" as const,
      },
    ],
    demo: true,
    knowledgeAssistantEnabled: true,
    onSelectRoute: () => {},
    onSelectProject: () => {},
    onSelectSpace: () => {},
    onOpenDocument: () => {},
    onCreateFromTemplate: () => {},
    onToggleAnnotationInbox: () => {},
    onToggleTransferDrawer: () => {},
    onToggleKnowledgeAssistant: () => {},
  };
  const markup = renderToStaticMarkup(
    React.createElement(commandPaletteMod.CommandPalette, baseProps),
  );
  assert.match(markup, /role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
  assert.match(markup, /aria-label="命令面板"/);
  assert.match(markup, /role="listbox"/);
  assert.match(markup, /aria-activedescendant="command-palette-option-0"/);
  assert.match(markup, /command-palette-action-create_from_template/);
  assert.match(markup, /command-palette-action-knowledge_assistant/);
  assert.match(markup, /command-palette-nav-templates/);
  assert.doesNotMatch(markup, /command-palette-nav-documents/);
  assert.match(markup, /knowledge_assistant|打开知识助手/);

  const archivedMarkup = renderToStaticMarkup(
    React.createElement(commandPaletteMod.CommandPalette, {
      ...baseProps,
      project: { ...baseProject, status: "archived" as const },
      spaces: [{ ...baseProps.spaces[0], role: "viewer" as const }],
      knowledgeAssistantEnabled: false,
    }),
  );
  assert.doesNotMatch(
    archivedMarkup,
    /command-palette-action-create_from_template/,
  );
  assert.doesNotMatch(
    archivedMarkup,
    /command-palette-action-knowledge_assistant/,
  );
});

test("P2-T162 UI wiring guards: ledger tabs/filters, review assignment, warn/block approval, return templates, editorial settings tab and CommandPalette mount", () => {
  const spaceDocs = readSrc("components/spaces/SpaceDocumentsTab.tsx");
  assert.match(spaceDocs, /label: "全部"/);
  assert.match(spaceDocs, /label: "待我审阅"/);
  assert.match(spaceDocs, /label: "我负责的"/);
  assert.match(spaceDocs, /label: "审核中"/);
  assert.match(spaceDocs, /reviewFilters:\s*true/);
  assert.match(spaceDocs, /space-doc-view-assigned-to-me/);
  assert.match(spaceDocs, /space-doc-view-owned-by-me/);
  assert.match(spaceDocs, /space-doc-view-in-review/);
  assert.match(spaceDocs, /subtreeOptions/);

  const overview = readSrc("components/overview/ProjectOverviewView.tsx");
  assert.match(overview, /overview-reviews-assigned-to-me/);
  assert.match(overview, /assignedToMeTotal/);
  assert.match(overview, /指派给我/);

  const toolbar = readSrc("components/documents/DocumentToolbar.tsx");
  assert.match(toolbar, /assignedReviewerUserId/);
  assert.match(toolbar, /hasOpenAnnotations/);
  assert.match(toolbar, /待我审阅/);
  assert.match(toolbar, /未指派审阅人/);
  assert.match(toolbar, /有未解决批注/);

  const submitDialog = readSrc(
    "components/editor/document-editor-parts/SubmitReviewDialog.tsx",
  );
  assert.match(submitDialog, /ReviewerPicker/);
  assert.match(submitDialog, /useEditorialReviewerCandidates/);
  assert.match(submitDialog, /session\.submit\(reviewerUserId \|\| null\)/);
  assert.match(submitDialog, /不会自动|不直接发布|批准后由站点单独发布/);

  const assignmentBar = readSrc("components/editor/ReviewerAssignmentBar.tsx");
  assert.match(assignmentBar, /ReviewerPicker/);
  assert.match(assignmentBar, /useEditorialReviewerCandidates/);
  assert.match(assignmentBar, /editor-assigned-reviewer/);
  assert.match(assignmentBar, /改派审阅人/);
  assert.match(assignmentBar, /由我接单/);
  assert.match(assignmentBar, /取消指派/);
  assert.match(assignmentBar, /session\.assignReviewer/);
  assert.match(assignmentBar, /assignedReviewerDisplayName/);

  const editorService = readSrc("services/editorService.ts");
  assert.match(editorService, /editorial\/reviewer-candidates/);
  assert.match(editorService, /editorial\/reviewer\?locale=/);
  assert.match(editorService, /"If-Match": etag/);
  assert.match(editorService, /"Idempotency-Key": idempotencyKey/);
  assert.match(editorService, /UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL/);

  const workbench = readSrc("components/editor/ContentReviewWorkbench.tsx");
  assert.match(workbench, /unresolvedAnnotationPolicy/);
  assert.match(workbench, /review-approve-open-annotations-btn/);
  assert.match(workbench, /review-approve-block-dialog/);
  assert.match(workbench, /review-approve-block-open-annotations-btn/);
  assert.match(workbench, /打开批注侧栏/);
  assert.match(workbench, /review-return-open-btn/);
  assert.match(workbench, /resolveRejectionTemplateOptions/);
  assert.match(workbench, /review-return-template-/);
  assert.match(workbench, /setReturnDraft\(template\.body\)/);
  assert.match(workbench, /openAnnotationsSignal/);
  assert.match(workbench, /仍可直接批准修订/);
  assert.match(workbench, /approveConfirmOpen/);

  const review = readSrc("components/editor/RevisionReview.tsx");
  assert.match(review, /EditorError/);
  assert.match(review, /UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL/);
  assert.match(review, /setOpenAnnotationsSignal/);
  assert.match(review, /getProjectEditorialSettings/);
  assert.match(review, /rejectionTemplates/);
  assert.match(review, /unresolvedAnnotationPolicy/);
  assert.match(review, /ReviewerAssignmentBar/);
  assert.match(review, /指派审阅人/);

  const docEditor = readSrc("components/editor/DocumentEditor.tsx");
  assert.match(docEditor, /ReviewerAssignmentBar/);
  const sessionSrc = readSrc("editor/editorSession.ts");
  assert.match(sessionSrc, /assignReviewer\(reviewerUserId: string \| null\)/);
  assert.match(sessionSrc, /reviewerUserId: p\.reviewerUserId/);
  assert.match(
    sessionSrc,
    /error\.code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL"/,
  );

  const settingsView = readSrc("components/settings/ProjectSettingsView.tsx");
  assert.match(settingsView, /TabsTrigger value="basic"/);
  assert.match(settingsView, /TabsTrigger value="ai"/);
  assert.match(settingsView, /value="editorial"/);
  assert.match(settingsView, /编校与审阅/);
  assert.match(settingsView, /ProjectEditorialSettingsSection/);
  assert.match(settingsView, /editorialDirty/);
  assert.match(settingsView, /setEditorialResetSignal/);
  assert.match(settingsView, /<FormActions/);

  const editorialSection = readSrc(
    "components/settings/ProjectEditorialSettingsSection.tsx",
  );
  assert.match(editorialSection, /getProjectEditorialSettings/);
  assert.match(editorialSection, /updateProjectEditorialSettings/);
  assert.match(editorialSection, /basis\.etag/);
  assert.match(editorialSection, /MAX_REJECTION_TEMPLATES/);
  assert.match(editorialSection, /validateRejectionTemplates/);
  assert.match(editorialSection, /writable/);
  assert.match(editorialSection, /仅项目管理员可保存/);
  assert.match(editorialSection, /<FormActions/);
  assert.match(editorialSection, /conflicted/);

  const palette = readSrc("components/shell/CommandPalette.tsx");
  assert.match(palette, /role="dialog"/);
  assert.match(palette, /aria-modal="true"/);
  assert.match(palette, /aria-activedescendant/);
  assert.match(palette, /event\.key === "Escape"/);
  assert.match(palette, /event\.preventDefault\(\)/);
  assert.match(palette, /event\.stopPropagation\(\)/);
  assert.match(palette, /COMMAND_PALETTE_SEARCH_DEBOUNCE_MS/);
  assert.match(palette, /AbortController/);
  assert.match(palette, /controller\.abort\(\)/);
  assert.match(palette, /requestAnimationFrame\(\(\) => target\?\.focus/);
  assert.doesNotMatch(palette, /window\.location\.hash/);
  assert.match(palette, /role="listbox"/);
  assert.match(palette, /role="option"/);
  assert.doesNotMatch(palette, /<button\b|<input\b|<select\b/);

  const paletteModel = readSrc("components/shell/commandPaletteModel.ts");
  assert.match(paletteModel, /isEditableKeyboardTarget/);
  assert.match(paletteModel, /\.closest\("\.ProseMirror"\)/);
  assert.match(paletteModel, /\[data-kdoc-editor\]|\.ProseMirror/);
  assert.doesNotMatch(paletteModel, /\[data-kdoc-editor\]/);

  const shell = readSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shell, /<CommandPalette\b/);
  assert.match(shell, /topbar-command-palette-btn/);
  assert.match(shell, /commandPaletteTrigger=/);
  assert.match(shell, /onSelectRoute=/);
  assert.match(shell, /onOpenDocumentFromPalette/);
  assert.match(shell, /onCreateFromTemplateFromPalette/);
  assert.match(shell, /⌘⇧K \/ Ctrl\+Shift\+K/);

  const topBar = readSrc("components/layout/TopBar.tsx");
  assert.match(topBar, /commandPaletteTrigger\?: ReactNode/);
  assert.match(topBar, /\{commandPaletteTrigger\}/);

  const quickSearch = readSrc("components/search/ProjectQuickSearch.tsx");
  assert.match(quickSearch, /role="search"/);
  assert.doesNotMatch(quickSearch, /CommandDialog|⌘K/);

  for (const rel of [
    "components/shell/CommandPalette.tsx",
    "components/shell/commandPaletteModel.ts",
    "components/editor/ReviewerAssignmentBar.tsx",
    "components/editor/useEditorialReviewerCandidates.ts",
    "components/editor/document-editor-parts/SubmitReviewDialog.tsx",
    "components/settings/ProjectEditorialSettingsSection.tsx",
    "components/settings/editorialSettingsModel.ts",
  ]) {
    assert.doesNotMatch(
      readSrc(rel),
      /\b(?:WorkingCopy|Keyset|AST|S3|Schema)\b/,
      `${rel} author-facing UI must not expose internal technical vocabulary`,
    );
  }
});

test("review return modal stays document-only, syncs comment before submit, and EditorError exposes structured pointer", () => {
  const workbench = readSrc("components/editor/ContentReviewWorkbench.tsx");
  assert.match(workbench, /const useReturnModal = entityKind === "document"/);
  assert.match(
    workbench,
    /if \(!useReturnModal\) \{\s*void decisionPanel\.onReturn\?\.\(\);\s*return;\s*\}/,
  );
  assert.match(
    workbench,
    /useReturnModal && returnOpen && decisionPanel\.onReturn/,
  );
  assert.match(
    workbench,
    /decisionPanel\.onCommentChange\?\.\(returnDraft\);\s*await decisionPanel\.onReturn\?\.\(returnDraft\);/,
  );

  const err = new EditorError(422, {
    code: "VALIDATION_FAILED",
    errors: [{ pointer: "/reviewerUserId" }],
  });
  assert.equal(err.pointer, "/reviewerUserId");

  const sessionSrc = readSrc("editor/editorSession.ts");
  assert.match(sessionSrc, /error\.pointer === "\/reviewerUserId"/);
  assert.doesNotMatch(sessionSrc, /error\.message\.includes\("审阅资格"\)/);

  const palette = readSrc("components/shell/CommandPalette.tsx");
  assert.match(palette, /document\.body\.style\.overflow = "hidden"/);
  assert.match(palette, /event\.key === "Tab"/);
  assert.doesNotMatch(palette, /text-\[11px\]/);
});
