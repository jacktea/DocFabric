import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_SPACE_TREE_DEPTH,
  buildAncestorBreadcrumbs,
  buildSpaceTree,
  computeDropMove,
  computeKeyboardMove,
  filterSpaceTree,
  getValidMoveParents,
} from "../components/spaces/spaceTreeModel.ts";
import {
  buildAllDocumentsHash,
  buildSpaceDocHash,
  buildSpaceFolderHash,
  buildSpaceWorkspaceHash,
  buildSpacesListHash,
  parseProjectHash,
} from "../utils/projectRoutes.ts";
import { HttpSpaceService } from "../services/spaceService.ts";
import { HttpDocumentService } from "../services/documentService.ts";
import {
  EditorError,
  HttpEditorService,
  MissingLocaleVariantError,
} from "../services/editorService.ts";
import type { SpaceTreeNodeItem } from "../types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function node(
  overrides: Partial<SpaceTreeNodeItem> &
    Pick<SpaceTreeNodeItem, "nodeId" | "kind">,
): SpaceTreeNodeItem {
  return {
    parentNodeId: null,
    position: 1,
    etag: `"etag-${overrides.nodeId}"`,
    name: overrides.kind === "folder" ? overrides.nodeId : null,
    documentId: overrides.kind === "document" ? overrides.nodeId : null,
    ownerUserId: null,
    displayTitle: overrides.kind === "document" ? overrides.nodeId : null,
    missingRequestedLocale: false,
    editorialState: overrides.kind === "document" ? "draft" : null,
    variants: [],
    ...overrides,
  };
}

test("spaceTreeModel: filter expands ancestors and preserves folder+doc hierarchy", () => {
  const nodes: SpaceTreeNodeItem[] = [
    node({ nodeId: "f-root", kind: "folder", name: "总指南", position: 1 }),
    node({
      nodeId: "f-sub",
      kind: "folder",
      parentNodeId: "f-root",
      name: "权限安全",
      position: 1,
    }),
    node({
      nodeId: "d-leaf",
      kind: "document",
      parentNodeId: "f-sub",
      displayTitle: "OIDC 单点登录配置",
      position: 1,
    }),
    node({
      nodeId: "d-other",
      kind: "document",
      parentNodeId: null,
      displayTitle: "快速入门",
      position: 2,
    }),
  ];

  const { filteredNodes, autoExpandedIds } = filterSpaceTree(nodes, "OIDC");
  assert.deepEqual(
    filteredNodes.map((n) => n.nodeId),
    ["f-root", "f-sub", "d-leaf"],
  );
  assert.ok(autoExpandedIds.has("f-root"));
  assert.ok(autoExpandedIds.has("f-sub"));
  assert.equal(autoExpandedIds.has("d-leaf"), false);

  const breadcrumbs = buildAncestorBreadcrumbs(nodes, "d-leaf");
  assert.deepEqual(
    breadcrumbs.map((b) => b.title),
    ["总指南", "权限安全"],
  );
});

test("spaceTreeModel: pointer drop & keyboard move block Folder under Document, cycles, and depth > 10", () => {
  const nodes: SpaceTreeNodeItem[] = [
    node({ nodeId: "f-1", kind: "folder", name: "目录A", position: 1 }),
    node({
      nodeId: "f-2",
      kind: "folder",
      name: "目录B",
      parentNodeId: "f-1",
      position: 1,
    }),
    node({
      nodeId: "d-parent",
      kind: "document",
      displayTitle: "父文档",
      position: 2,
    }),
    node({
      nodeId: "d-child",
      kind: "document",
      parentNodeId: "d-parent",
      displayTitle: "子文档",
      position: 1,
    }),
    node({
      nodeId: "f-sibling",
      kind: "folder",
      name: "同级目录C",
      position: 3,
    }),
  ];

  // Pointer drop: Folder inside Document or before/after nested child of a Document -> forbidden
  const dropFolderIntoDoc = computeDropMove(nodes, "f-1", "d-parent", "inside");
  assert.equal(dropFolderIntoDoc.allowed, false);

  const dropFolderNextToDocChild = computeDropMove(
    nodes,
    "f-1",
    "d-child",
    "after",
  );
  assert.equal(dropFolderNextToDocChild.allowed, false);

  // Pointer drop: Folder into another Folder -> allowed
  const dropFolderIntoFolder = computeDropMove(
    nodes,
    "f-sibling",
    "f-1",
    "inside",
  );
  assert.equal(dropFolderIntoFolder.allowed, true);
  assert.equal(dropFolderIntoFolder.parentNodeId, "f-1");

  // Pointer drop: Folder into its own descendant (cycle) -> forbidden
  const cycleDrop = computeDropMove(nodes, "f-1", "f-2", "inside");
  assert.equal(cycleDrop.allowed, false);

  // Keyboard indent: Folder whose previous sibling is a Document -> forbidden
  const indentUnderDoc = computeKeyboardMove(nodes, "f-sibling", "indent");
  assert.equal(indentUnderDoc.allowed, false);
  assert.match(indentUnderDoc.reason ?? "", /文档/);

  // Keyboard indent: Document whose previous sibling is a Document -> allowed
  const docPair: SpaceTreeNodeItem[] = [
    node({ nodeId: "d-1", kind: "document", position: 1 }),
    node({ nodeId: "d-2", kind: "document", position: 2 }),
  ];
  const docIndent = computeKeyboardMove(docPair, "d-2", "indent");
  assert.equal(docIndent.allowed, true);
  assert.equal(docIndent.parentNodeId, "d-1");

  // getValidMoveParents: Folder excludes Documents and descendants; Document allows folders and other documents
  const folderParents = getValidMoveParents(nodes, "f-1");
  assert.equal(
    folderParents.some((p) => p.kind === "document"),
    false,
  );
  assert.equal(
    folderParents.some((p) => p.nodeId === "f-1" || p.nodeId === "f-2"),
    false,
  );
  assert.ok(folderParents.some((p) => p.nodeId === "f-sibling"));

  const docParents = getValidMoveParents(nodes, "d-child");
  assert.ok(docParents.some((p) => p.nodeId === "f-1"));
  assert.ok(docParents.some((p) => p.nodeId === "d-parent"));

  // Depth limit (MAX_SPACE_TREE_DEPTH = 10)
  const deepChain: SpaceTreeNodeItem[] = [];
  for (let i = 1; i <= MAX_SPACE_TREE_DEPTH; i++) {
    deepChain.push(
      node({
        nodeId: `f-${i}`,
        kind: "folder",
        parentNodeId: i === 1 ? null : `f-${i - 1}`,
        position: 1,
      }),
    );
  }
  const extraFolder = node({ nodeId: "f-extra", kind: "folder", position: 2 });
  const tooDeep = computeDropMove(
    [...deepChain, extraFolder],
    "f-extra",
    `f-${MAX_SPACE_TREE_DEPTH}`,
    "inside",
  );
  assert.equal(tooDeep.allowed, false);
  assert.equal(buildSpaceTree(deepChain)[0]?.depth, 1);
});

test("HttpSpaceService: unified tree CRUD, strong If-Match, 412 conflict, 204 and 409 FOLDER_NOT_EMPTY/NODE_IN_USE", async () => {
  const calls: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
  }[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach(
      (v, k) => (headers[k.toLowerCase()] = v),
    );
    calls.push({
      method,
      url,
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const pathName = new URL(url, "http://x").pathname;

    if (pathName === "/api/v1/spaces/sp-1/tree" && method === "GET") {
      return new Response(
        JSON.stringify({
          spaceId: "sp-1",
          projectId: "proj-1",
          defaultLocale: "zh-CN",
          requestedLocale: "en-US",
          nodes: [
            node({ nodeId: "f-1", kind: "folder", name: "Folder 1" }),
            node({
              nodeId: "d-1",
              kind: "document",
              parentNodeId: "f-1",
              displayTitle: "Doc 1",
              editorialState: "approved",
              variants: [
                {
                  locale: "en-US",
                  title: "Doc 1",
                  editorialState: "approved",
                  approvedRevision: 2,
                  reviewRevision: null,
                  hasUnapprovedChanges: true,
                },
                {
                  locale: "zh-CN",
                  title: "文档 1",
                  editorialState: "approved",
                  approvedRevision: 1,
                  reviewRevision: null,
                  hasUnapprovedChanges: false,
                },
              ],
            }),
          ],
          summary: { totalNodes: 2, folderCount: 1, documentCount: 1 },
          authorization: {
            principalId: "u-1",
            organizationId: "o-1",
            projectId: "proj-1",
            spaceId: "sp-1",
            role: "editor",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (pathName === "/api/v1/spaces/sp-1/folders" && method === "POST") {
      return new Response(
        JSON.stringify({
          nodeId: "f-new",
          spaceId: "sp-1",
          projectId: "proj-1",
          kind: "folder",
          parentNodeId: null,
          position: 2,
          name: "New Folder",
          slug: "new-folder",
          documentId: null,
        }),
        {
          status: 201,
          headers: { "Content-Type": "application/json", ETag: '"f-new-etag"' },
        },
      );
    }

    if (
      pathName === "/api/v1/spaces/sp-1/nodes/f-stale" &&
      method === "PATCH"
    ) {
      return new Response(JSON.stringify({ code: "RESOURCE_CONFLICT" }), {
        status: 412,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (pathName === "/api/v1/spaces/sp-1/nodes/f-1" && method === "PATCH") {
      return new Response(
        JSON.stringify({
          nodeId: "f-1",
          spaceId: "sp-1",
          projectId: "proj-1",
          kind: "folder",
          parentNodeId: null,
          position: 1,
          name: "Renamed",
          slug: "renamed",
          documentId: null,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"f-1-etag-2"' },
        },
      );
    }

    if (
      pathName === "/api/v1/spaces/sp-1/nodes/f-empty" &&
      method === "DELETE"
    ) {
      return new Response(null, { status: 204 });
    }
    if (
      pathName === "/api/v1/spaces/sp-1/nodes/f-nonempty" &&
      method === "DELETE"
    ) {
      return new Response(JSON.stringify({ code: "FOLDER_NOT_EMPTY" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (
      pathName === "/api/v1/spaces/sp-1/nodes/f-inuse" &&
      method === "DELETE"
    ) {
      return new Response(JSON.stringify({ code: "NODE_IN_USE" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    const spaceService = new HttpSpaceService("/api/v1", () => ({
      Authorization: "Bearer tok",
    }));

    const tree = await spaceService.getSpaceTree("sp-1", "en-US");
    assert.equal(tree.nodes.length, 2);
    const docNode = tree.nodes.find((n) => n.nodeId === "d-1");
    assert.equal(docNode?.variants[0]?.hasUnapprovedChanges, true);
    assert.equal(docNode?.variants[1]?.hasUnapprovedChanges, false);
    assert.ok(
      calls.some((c) => c.url.includes("/spaces/sp-1/tree?locale=en-US")),
    );

    const created = await spaceService.createSpaceFolder(
      "sp-1",
      { name: "New Folder" },
      "idem-folder-1",
    );
    assert.equal(created.nodeId, "f-new");
    assert.equal(created.etag, '"f-new-etag"');
    const postCall = calls.find((c) => c.method === "POST");
    assert.equal(postCall?.headers["idempotency-key"], "idem-folder-1");

    const updated = await spaceService.updateSpaceNode(
      "sp-1",
      "f-1",
      { name: "Renamed" },
      '"f-1-etag-1"',
    );
    assert.equal(updated.name, "Renamed");
    assert.equal(updated.etag, '"f-1-etag-2"');
    const patchCall = calls.find((c) => c.method === "PATCH");
    assert.equal(patchCall?.headers["if-match"], '"f-1-etag-1"');

    await assert.rejects(
      () =>
        spaceService.updateSpaceNode(
          "sp-1",
          "f-stale",
          { position: 2 },
          '"old"',
        ),
      (err: unknown) => (err as { status?: number }).status === 412,
    );

    await spaceService.deleteSpaceFolder("sp-1", "f-empty", '"etag-empty"');

    await assert.rejects(
      () => spaceService.deleteSpaceFolder("sp-1", "f-nonempty", '"etag-1"'),
      (err: unknown) =>
        (err as { status?: number }).status === 409 &&
        /先移出全部子项/.test((err as Error).message),
    );

    await assert.rejects(
      () => spaceService.deleteSpaceFolder("sp-1", "f-inuse", '"etag-2"'),
      (err: unknown) =>
        (err as { status?: number }).status === 409 &&
        /站点内容来源或站点导航引用/.test((err as Error).message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpEditorService & HttpDocumentService: duplicateDocument, createVariant (incl 409) & MissingLocaleVariantError", async () => {
  const originalFetch = globalThis.fetch;
  const authCtx = {
    principalId: "u-1",
    organizationId: "o-1",
    projectId: "proj-1",
    spaceId: "sp-1",
    role: "editor" as const,
  };
  const baseDoc = {
    documentId: "doc-1",
    projectId: "proj-1",
    spaceId: "sp-1",
    ownerUserId: "u-1",
    parentNodeId: null,
    position: 1,
    ancestorPath: [],
    variants: [
      {
        locale: "zh-CN",
        title: "中文标题",
        editorialState: "approved" as const,
        approvedRevision: 2,
        reviewRevision: null,
        audience: "Customer" as const,
      },
    ],
    authorization: authCtx,
  };

  const calls: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
  }[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach(
      (v, k) => (headers[k.toLowerCase()] = v),
    );
    calls.push({
      method,
      url,
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const pathName = new URL(url, "http://x").pathname;
    const json = (
      data: unknown,
      status = 200,
      extra: Record<string, string> = {},
    ) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...extra },
      });

    if (pathName === "/api/v1/documents/doc-1")
      return json(baseDoc, 200, { ETag: '"doc-etag-1"' });
    if (pathName === "/api/v1/documents/doc-1/governance")
      return json(
        { ownerUserId: "u-1", reviewDate: null, expirationDate: null },
        200,
        { ETag: '"gov-1"' },
      );
    if (pathName === "/api/v1/spaces/sp-1")
      return json({ name: "用户指南", lifecycle: "active" });
    if (pathName === "/api/v1/projects/proj-1")
      return json({
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: authCtx,
      });
    if (pathName === "/api/v1/projects/proj-1/versions")
      return json({ items: [], nextCursor: null });
    if (pathName === "/api/v1/projects/proj-1/spaces")
      return json({
        items: [
          {
            spaceId: "sp-1",
            projectId: "proj-1",
            name: "用户指南",
            lifecycle: "active",
            authorization: authCtx,
          },
          {
            spaceId: "sp-2",
            projectId: "proj-1",
            name: "开发文档",
            lifecycle: "active",
            authorization: authCtx,
          },
        ],
        nextCursor: null,
      });
    if (pathName === "/api/v1/projects/proj-1/permissions")
      return json({ actions: ["edit"] });
    if (pathName === "/api/v1/documents/doc-1/variants" && method === "POST") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.locale === "zh-CN") {
        return json({ code: "VARIANT_ALREADY_EXISTS" }, 409);
      }
      return json(
        {
          ...baseDoc,
          variants: [
            ...baseDoc.variants,
            {
              locale: body.locale,
              title: body.title ?? "EN Title",
              editorialState: "draft",
              approvedRevision: null,
              reviewRevision: null,
            },
          ],
        },
        201,
        { ETag: '"doc-etag-2"' },
      );
    }
    if (pathName === "/api/v1/documents/doc-1/duplicate" && method === "POST") {
      return json(
        {
          ...baseDoc,
          documentId: "doc-copy-9",
          spaceId: "sp-2",
          parentNodeId: "f-dest",
          variants: baseDoc.variants.map((v) => ({
            ...v,
            editorialState: "draft",
            approvedRevision: null,
            reviewRevision: null,
          })),
        },
        201,
        { ETag: '"doc-copy-etag"' },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    const editorApi = new HttpEditorService("/api/v1", "tok");
    // Missing locale variant raises MissingLocaleVariantError instead of generic 404
    await assert.rejects(
      () => editorApi.load("doc-1", "en-US", "proj-1"),
      (err: unknown) =>
        err instanceof MissingLocaleVariantError &&
        err.requestedLocale === "en-US" &&
        err.document.documentId === "doc-1",
    );

    // 409 VARIANT_ALREADY_EXISTS preserves explicit error code
    await assert.rejects(
      () =>
        editorApi.createVariant(
          "doc-1",
          { locale: "zh-CN", title: "Dup" },
          "idem-dup-loc",
        ),
      (err: unknown) =>
        err instanceof EditorError &&
        err.status === 409 &&
        err.code === "VARIANT_ALREADY_EXISTS",
    );

    const createdVariant = await editorApi.createVariant(
      "doc-1",
      {
        locale: "en-US",
        copyFromLocale: "zh-CN",
        copyBasis: "approved_revision",
      },
      "idem-add-loc",
    );
    assert.equal(createdVariant.value.variants.length, 2);

    const docService = new HttpDocumentService("/api/v1");
    const dupItem = await docService.duplicateDocument(
      "doc-1",
      {
        targetSpaceId: "sp-2",
        parentNodeId: "f-dest",
        title: "副本",
        localeMode: "all",
      },
      "idem-dup-doc",
    );
    assert.equal(dupItem.id, "doc-copy-9");
    assert.equal(dupItem.spaceId, "sp-2");
    assert.equal(dupItem.parentNodeId, "f-dest");
    assert.equal(dupItem.editorialState, "draft");
    assert.equal(dupItem.approvedRevision, null);
    assert.ok(
      calls.some(
        (c) =>
          c.method === "POST" &&
          c.url.endsWith("/documents/doc-1/duplicate") &&
          c.headers["idempotency-key"] === "idem-dup-doc",
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("projectRoutes: canonical space/tree hashes and legacy document deep-link preservation", () => {
  assert.equal(
    buildSpaceWorkspaceHash("proj-1", "sp-1"),
    "/projects/proj-1/spaces/sp-1",
  );
  assert.equal(
    buildSpaceWorkspaceHash("proj-1", "sp-1", { tab: "settings", demo: true }),
    "/projects/proj-1/spaces/sp-1/settings?demo=fixture",
  );
  assert.equal(
    buildSpaceFolderHash("proj-1", "sp-1", "f-1", { locale: "en-US" }),
    "/projects/proj-1/spaces/sp-1/folders/f-1?locale=en-US",
  );
  assert.equal(
    buildAllDocumentsHash("proj-1", false),
    "/projects/proj-1/documents",
  );
  assert.equal(
    buildSpacesListHash("proj-1", { create: true }),
    "/projects/proj-1/spaces?create=open",
  );

  // Canonical document route parsing
  const canonical = parseProjectHash(
    "#/projects/proj-1/spaces/sp-1/docs/doc-1/review?locale=en-US&blockId=b-9",
  );
  assert.equal(canonical.scope, "project");
  assert.equal(canonical.projectKey, "proj-1");
  assert.equal(canonical.route, "spaces");
  assert.equal(canonical.spaceId, "sp-1");
  assert.equal(canonical.spaceTab, "workspace");
  assert.equal(canonical.documentId, "doc-1");
  assert.equal(canonical.reviewMode, true);
  assert.equal(canonical.query.get("blockId"), "b-9");

  // Legacy deep links preserve all governance / search inline params
  const legacyPath = parseProjectHash(
    "#/projects/proj-1/documents/doc-2?locale=zh-CN&blockId=blk-7&referenceType=documentRef&targetId=doc-9&anchor=sec-1",
  );
  assert.equal(legacyPath.route, "documents");
  assert.equal(legacyPath.deepLinkDocumentId, "doc-2");

  const rebuilt = buildSpaceDocHash({
    projectId: "proj-1",
    spaceId: "sp-resolved",
    documentId: legacyPath.deepLinkDocumentId!,
    extraQuery: legacyPath.query,
  });
  assert.match(
    rebuilt,
    /^\/projects\/proj-1\/spaces\/sp-resolved\/docs\/doc-2\?/,
  );
  assert.match(rebuilt, /blockId=blk-7/);
  assert.match(rebuilt, /referenceType=documentRef/);
  assert.match(rebuilt, /targetId=doc-9/);
  assert.match(rebuilt, /anchor=sec-1/);

  const legacyQuery = parseProjectHash(
    "#/project/proj-1/documents?documentId=doc-3&intent=governance_review",
  );
  assert.equal(legacyQuery.route, "documents");
  assert.equal(legacyQuery.deepLinkDocumentId, "doc-3");
  assert.equal(legacyQuery.query.get("intent"), "governance_review");

  // Retired versions route smoothly falls back to Project Overview (ADR-057)
  const retiredCanonical = parseProjectHash("#/projects/proj-1/versions");
  assert.equal(retiredCanonical.scope, "project");
  assert.equal(retiredCanonical.projectKey, "proj-1");
  assert.equal(retiredCanonical.route, "overview");

  const retiredLegacy = parseProjectHash("#/project/airplm/versions?tab=old");
  assert.equal(retiredLegacy.scope, "project");
  assert.equal(retiredLegacy.projectKey, "airplm");
  assert.equal(retiredLegacy.route, "overview");

  // Space documents management tab & project-level templates route
  const spaceDocs = parseProjectHash(
    "#/projects/proj-1/spaces/sp-1/documents?subtree=fld-1",
  );
  assert.equal(spaceDocs.scope, "project");
  assert.equal(spaceDocs.route, "spaces");
  assert.equal(spaceDocs.spaceId, "sp-1");
  assert.equal(spaceDocs.spaceTab, "documents");
  assert.equal(spaceDocs.query.get("subtree"), "fld-1");

  const templatesRoute = parseProjectHash(
    "#/projects/proj-1/templates?createDoc=open",
  );
  assert.equal(templatesRoute.scope, "project");
  assert.equal(templatesRoute.route, "templates");
  assert.equal(templatesRoute.query.get("createDoc"), "open");
});

test("UI invariants: sidebar single 知识空间 menu + 模板库 (retired 全部文档), workspace top-left tree toggle, Dirty Guard three options, Properties zero Collection, and subtree selectors", () => {
  const sidebarSrc = fs.readFileSync(
    path.join(srcRoot, "components/layout/ProjectSidebar.tsx"),
    "utf8",
  );
  assert.match(sidebarSrc, /renderNavItem\(spacesItem\)/);
  assert.doesNotMatch(sidebarSrc, /MAX_SIDEBAR_ACTIVE_SPACES/);
  assert.doesNotMatch(sidebarSrc, /sidebar-create-space/);

  const mockDataSrc = fs.readFileSync(
    path.join(srcRoot, "constants/navigation.ts"),
    "utf8",
  );
  assert.match(mockDataSrc, /label:\s*"知识空间"/);
  assert.match(mockDataSrc, /label:\s*"模板库"/);
  assert.doesNotMatch(mockDataSrc, /label:\s*"全部文档"/);

  const spaceListSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceListView.tsx"),
    "utf8",
  );
  assert.match(spaceListSrc, /onSelectSpace\(s\.id,\s*"workspace"\)/);
  assert.doesNotMatch(spaceListSrc, /console-inspector|SpaceInspector/);

  const workspaceSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );
  assert.match(workspaceSrc, /保存并切换/);
  assert.match(workspaceSrc, /放弃未保存修改并切换/);
  assert.match(workspaceSrc, /取消/);
  assert.match(workspaceSrc, /文档目录/);
  assert.match(workspaceSrc, /hidden lg:flex/);
  assert.match(workspaceSrc, /lg:hidden/);
  assert.match(workspaceSrc, /leftToolbarSlot=\{treeToggleControl\}/);
  assert.doesNotMatch(
    workspaceSrc,
    /<DetailHeader[\s\S]*?workspace-toggle-tree-btn/,
  );
  const loadBlockMatch = workspaceSrc.match(
    /const loadWorkspaceData = useCallback\([\s\S]*?\n  \);/,
  );
  assert.ok(loadBlockMatch, "loadWorkspaceData must exist");
  const depsTail = loadBlockMatch[0].slice(loadBlockMatch[0].lastIndexOf("["));
  assert.doesNotMatch(depsTail, /selectedDocumentId|selectedLocale/);
  assert.match(workspaceSrc, /suspendAutoSave=\{pendingTransition !== null\}/);
  assert.match(workspaceSrc, /allowNextLeaveRef\.current = true/);

  const docEditorSrc = documentEditorSource(
    path.join(srcRoot, "components/editor/DocumentEditor.tsx"),
  );
  const editorSessionSrc = fs.readFileSync(
    path.join(srcRoot, "editor/editorSession.ts"),
    "utf8",
  );
  assert.match(docEditorSrc, /s\.discardWorkingChanges\(\)/);
  assert.match(
    editorSessionSrc,
    /discardWorkingChanges\(\)\s*\{[\s\S]*?this\.dirty = false;/,
  );

  const addLocaleModalSrc = fs.readFileSync(
    path.join(srcRoot, "components/editor/AddLocaleVariantModal.tsx"),
    "utf8",
  );
  assert.doesNotMatch(addLocaleModalSrc, /text:\s*""/);
  const propIdx = docEditorSrc.indexOf("editor-properties-location");
  assert.notEqual(propIdx, -1);
  const propSlice = docEditorSrc.slice(propIdx, propIdx + 1200);
  assert.doesNotMatch(propSlice, /Collection|主集合|添加到集合/i);

  const sourcesTabSrc = fs.readFileSync(
    path.join(srcRoot, "components/sites/SiteSourcesTab.tsx"),
    "utf8",
  );
  assert.match(sourcesTabSrc, /kind === "subtree"/);
  assert.match(sourcesTabSrc, /rootNodeId/);

  const navTabSrc = fs.readFileSync(
    path.join(srcRoot, "components/sites/SiteNavigationTab.tsx"),
    "utf8",
  );
  assert.match(navTabSrc, /kind === "subtree"/);
  assert.match(navTabSrc, /rootNodeId/);
});

test("spaceTreeModel & fixture: localized folder labels project displayTitle, filter across locales, and persist on create/update", async () => {
  const { nodeLabel } = await import("../components/spaces/spaceTreeModel.ts");
  const { DefaultSpaceService } =
    await import("../fixtures/services/spaceServiceFixture.ts");

  const folderNode = node({
    nodeId: "f-i18n",
    kind: "folder",
    name: "快速上手",
    labels: { "en-US": "Quick Start", ja: "クイックスタート" },
    displayTitle: "Quick Start",
  });
  assert.equal(nodeLabel(folderNode), "Quick Start");
  const { filteredNodes } = filterSpaceTree([folderNode], "クイック");
  assert.equal(filteredNodes.length, 1);

  const fixture = new DefaultSpaceService();
  const created = await fixture.createSpaceFolder("space-user-guide", {
    name: "部署指南",
    labels: { "en-US": "Deployment Guide" },
  });
  assert.deepEqual(created.labels, { "en-US": "Deployment Guide" });

  const enTree = await fixture.getSpaceTree("space-user-guide", "en-US");
  const foundEn = enTree.nodes.find(
    (n: SpaceTreeNodeItem) => n.nodeId === created.nodeId,
  );
  assert.equal(foundEn?.displayTitle, "Deployment Guide");
  assert.equal(foundEn?.missingRequestedLocale, false);

  const frTree = await fixture.getSpaceTree("space-user-guide", "fr-FR");
  const foundFr = frTree.nodes.find(
    (n: SpaceTreeNodeItem) => n.nodeId === created.nodeId,
  );
  assert.equal(foundFr?.displayTitle, "部署指南");
  assert.equal(foundFr?.missingRequestedLocale, true);

  const cleared = await fixture.updateSpaceNode(
    "space-user-guide",
    created.nodeId,
    { labels: {} },
    created.etag,
  );
  assert.equal(cleared.labels, undefined);
});

test("space top-level global locale switcher & folder modal presets: routes, global catalog, and folder selection switching", async () => {
  const { buildLocaleOptions, LOCALE_PRESETS } =
    await import("../components/common/localeCatalog.ts");

  assert.equal(
    buildSpaceWorkspaceHash("proj-1", "sp-1", {
      tab: "workspace",
      locale: "en-US",
    }),
    "/projects/proj-1/spaces/sp-1?locale=en-US",
  );
  assert.equal(
    buildSpaceWorkspaceHash("proj-1", "sp-1", {
      tab: "overview",
      locale: "en-US",
    }),
    "/projects/proj-1/spaces/sp-1/overview?locale=en-US",
  );

  const localeOptions = buildLocaleOptions(["zh-CN", "pt-BR"]);
  assert.equal(localeOptions.length, LOCALE_PRESETS.length + 1);
  assert.equal(
    localeOptions.filter((o) => o.value.toLowerCase() === "zh-cn").length,
    1,
  );
  const customOpt = localeOptions.find((o) => o.value === "pt-BR");
  assert.ok(customOpt);
  assert.equal(customOpt.isPreset, false);

  const treePanelSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceTreePanel.tsx"),
    "utf8",
  );
  assert.doesNotMatch(treePanelSrc, /space-tree-locale-select/);
  assert.doesNotMatch(treePanelSrc, /目录语言/);

  const workspaceSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );
  assert.match(workspaceSrc, /data-testid="space-locale-select"/);
  assert.match(workspaceSrc, /buildLocaleOptions/);
  assert.match(
    workspaceSrc,
    /data-testid="space-compact-header"[\s\S]*?renderSpaceLocaleSelect\("compact"\)/,
  );
  assert.match(
    workspaceSrc,
    /handleChangeSpaceLocale[\s\S]*?selectedFolderId[\s\S]*?onSelectFolder\(selectedFolderId,\s*\{\s*locale:\s*nextLocale\s*\}\)/,
  );

  const slotSrc = fs.readFileSync(
    path.join(srcRoot, "components/shell/WorkspaceSlot.tsx"),
    "utf8",
  );
  assert.match(
    slotSrc,
    /onSelectFolder=\{\(folderId,\s*opts\)\s*=>[\s\S]*?locale:\s*opts\?\.locale\s*\?\?\s*editorParams\.get\("locale"\)/,
  );

  const modalsSrc = fs.readFileSync(
    path.join(srcRoot, "components/spaces/SpaceNodeModals.tsx"),
    "utf8",
  );
  assert.match(modalsSrc, /LOCALE_PRESETS/);
  assert.doesNotMatch(modalsSrc, /folder-label-custom-locale/);
});
