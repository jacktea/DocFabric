import test from "node:test";
import assert from "node:assert/strict";
import {
  HOME_ROUTE,
  MAX_NAVIGATION_DEPTH,
  MAX_NAVIGATION_NODES,
  ROUTE_PATTERN,
  convertToManual,
  countNodes,
  draftIssues,
  findNode,
  flattenNodes,
  indexResolved,
  insertNode,
  conflictsByNode,
  lostByNode,
  makeCollection,
  makeGroup,
  makePage,
  moveNode,
  paletteDocuments,
  removeNode,
  resolveCollectionScopeLabel,
  slugify,
  treeDepth,
  updateNode,
  type ResolvedNavigationNode,
} from "../components/sites/siteNavigation.ts";
import type {
  SiteNavigationNode,
  SiteNavigationResolution,
} from "../services/siteService.ts";

function group(
  nodeId: string,
  route: string,
  children: SiteNavigationNode[] = [],
): SiteNavigationNode {
  return makeGroup(nodeId, `分组 ${nodeId}`, route, children);
}
function page(nodeId: string, route: string, documentId: string) {
  return makePage(nodeId, `页面 ${nodeId}`, route, documentId);
}

const demoTree: SiteNavigationNode[] = [
  group("g1", "/docs", [
    page("p1", "/docs/guide", "doc-a"),
    group("g2", "/docs/inner", [page("p2", "/docs/inner/more", "doc-b")]),
  ]),
  page("p3", "/six", "doc-c"),
];

test("P3-T003: tree helpers keep node identity stable and never mutate", () => {
  const before = JSON.stringify(demoTree);
  assert.equal(countNodes(demoTree), 5);
  assert.equal(treeDepth(demoTree), 3);
  assert.equal(findNode(demoTree, "p2")?.documentId, "doc-b");
  const renamed = updateNode(demoTree, "p1", (n) => ({
    ...n,
    label: "改名",
  }));
  assert.equal(JSON.stringify(demoTree), before, "input tree must not mutate");
  assert.equal(findNode(renamed, "p1")?.label, "改名");
  const without = removeNode(demoTree, "g2");
  assert.deepEqual(
    flattenNodes(without).map((f) => f.node.nodeId),
    ["g1", "p1", "p3"],
  );
});

test("P3-T003: insert appends under the parent and move covers up/down/indent/outdent", () => {
  const grown = insertNode(demoTree, "g1", page("p9", "/docs/nine", "doc-d"));
  assert.equal(findNode(grown, "p9")?.route, "/docs/nine");
  const moved = moveNode(demoTree, "p3", "up");
  assert.equal(moved[0]?.nodeId, "p3", "p3 swaps with the g1 group at root");
  const swapped = moveNode(moved, "p3", "down");
  assert.equal(swapped[0]?.nodeId, "g1");
  const indented = moveNode(demoTree, "p3", "indent");
  assert.equal(
    findNode(indented, "p3")?.nodeId,
    "p3",
    "root nodes cannot indent",
  );
  const inner = moveNode(demoTree, "p2", "outdent");
  const innerFlat = flattenNodes(inner);
  assert.equal(innerFlat.find((f) => f.node.nodeId === "p2")?.depth, 2);
  assert.equal(
    innerFlat.find((f) => f.node.nodeId === "p2")?.parentId,
    "g1",
    "p2 moves after g2 inside g1",
  );
});

test("P3-T037: a document page may parent manual child pages", () => {
  const nested = [
    makePage("p1", "指南", "/guide", "doc-a", [
      makePage("p1a", "子页", "/guide/child", "doc-b"),
    ]),
    page("p2", "/six", "doc-c"),
  ];
  assert.deepEqual(
    flattenNodes(nested).map((f) => [f.node.nodeId, f.depth, f.parentId]),
    [
      ["p1", 1, null],
      ["p1a", 2, "p1"],
      ["p2", 1, null],
    ],
  );
  assert.equal(treeDepth(nested), 2);
  assert.equal(findNode(nested, "p1a")?.documentId, "doc-b");
  const updated = updateNode(nested, "p1a", (n) => ({ ...n, label: "改名" }));
  assert.equal(findNode(updated, "p1a")?.label, "改名");
  assert.equal(nested[0].children?.[0]?.label, "子页", "input tree immutable");
  assert.deepEqual(
    flattenNodes(removeNode(nested, "p1a")).map((f) => f.node.nodeId),
    ["p1", "p2"],
  );

  // Indent under the previous document page, not only under a group.
  const rootOnly = [page("a", "/a", "doc-a"), page("b", "/b", "doc-b")];
  const indented = moveNode(rootOnly, "b", "indent");
  assert.equal(indented.length, 1, "b becomes a child of a");
  assert.equal(indented[0].children?.[0]?.nodeId, "b");
  // A collection's children stay generated: it never becomes a manual parent.
  const withCollection = [
    makeCollection("c1", "集合", "/c", "space-1", "col-a"),
    page("d", "/d", "doc-d"),
  ];
  assert.equal(
    moveNode(withCollection, "d", "indent")[0]?.children,
    null,
    "collection references cannot own manual children",
  );
});

test("P3-T003: draft issues block duplicate routes, the reserved home route and bounds", () => {
  const dup = [page("a", "/same", "doc-a"), page("b", "/same", "doc-b")];
  assert.ok(draftIssues(dup).some((i) => i.message.includes("重复")));
  assert.ok(
    draftIssues([page("a", HOME_ROUTE, "doc-a")]).some((i) =>
      i.message.includes("保留"),
    ),
  );
  assert.ok(
    draftIssues([page("a", "docs/x", "doc-a")]).some((i) =>
      i.message.includes("/"),
    ),
  );
  const ids = Array.from({ length: MAX_NAVIGATION_NODES + 1 }, (_, i) =>
    page(`n${i}`, `/r${i}`, "doc-a"),
  );
  assert.ok(draftIssues(ids).some((i) => i.message.includes("上限")));
  let deep: SiteNavigationNode = page("leaf", "/deep/leaf", "doc-a");
  for (let i = MAX_NAVIGATION_DEPTH; i >= 1; i--) {
    deep = group(`g${i}`, `/${"/x".repeat(i)}`, [deep]);
  }
  assert.ok(
    draftIssues([deep]).some((i) => i.message.includes("层级")),
    "depth beyond the contract cap is a draft issue",
  );
  assert.deepEqual(draftIssues(demoTree), []);
});

function resolved(
  over: Partial<ResolvedNavigationNode>,
): ResolvedNavigationNode {
  return {
    kind: "page",
    nodeId: "x",
    label: "文档",
    route: "/docs/x",
    children: null,
    documentId: "doc-a",
    spaceId: null,
    collectionId: null,
    state: "ok",
    publishable: true,
    fallback: false,
    unusableReason: null,
    generatedCount: 0,
    publishableCount: 0,
    ...over,
  };
}

test("P3-T003: convertToManual materializes generated children as manual pages", () => {
  const collection = makeCollection("c1", "集合", "/col", "space-1", "col-a");
  const resolvedNode = resolved({
    kind: "collection",
    nodeId: "c1",
    documentId: null,
    collectionId: "col-a",
    spaceId: "space-1",
    generatedCount: 2,
    publishableCount: 1,
    children: [
      resolved({ nodeId: "gen-1", route: "/col/doc-a", documentId: "doc-a" }),
      resolved({
        nodeId: "gen-2",
        route: "/col/doc-b",
        documentId: "doc-b",
        publishable: false,
        unusableReason: "no_approved_revision",
      }),
    ],
  });
  let seq = 0;
  const manual = convertToManual(collection, resolvedNode, () => `m${++seq}`);
  assert.equal(manual.kind, "group");
  assert.equal(manual.nodeId, "c1", "the reference keeps its stable node id");
  const children = manual.children ?? [];
  assert.deepEqual(
    children.map((c) => c.documentId),
    ["doc-a", "doc-b"],
  );
  assert.ok(children.every((c) => c.kind === "page" && c.children === null));
  assert.deepEqual(
    children.map((c) => c.route),
    ["/col/doc-a", "/col/doc-b"],
    "generated routes carry over so the preview stays truthful",
  );
  const orphan = convertToManual(
    collection,
    resolved({ nodeId: "c1", children: null }),
    () => "m",
  );
  assert.deepEqual(orphan.children, [], "no resolution materializes no pages");
});

test("P3-T003: resolution indexes, conflicts, lost sources and palette dedupe", () => {
  const resolution = {
    siteId: "s",
    projectId: "p",
    defaultLocale: "en",
    fallbackLocale: null,
    missingLocalePolicy: "hide",
    productVersionId: null,
    nodes: [
      resolved({
        nodeId: "c1",
        kind: "collection",
        children: [
          resolved({
            nodeId: "gen-1",
            route: "/col/doc-a",
            documentId: "doc-a",
          }),
        ],
      }),
      resolved({ nodeId: "px", route: "/col/doc-a", documentId: "doc-x" }),
    ],
    conflicts: [{ route: "/col/doc-a", nodeIds: ["gen-1", "px"] }],
    lostSources: [
      {
        nodeId: "c9",
        spaceId: "space-9",
        collectionId: "col-9",
        reason: "outside_sources",
      },
    ],
    archivedSpaces: ["space-9"],
    available: [
      {
        kind: "space",
        label: "指南",
        spaceId: "space-1",
        collectionId: null,
        archivedSpace: false,
        documents: [
          {
            documentId: "doc-a",
            label: "A",
            publishable: true,
            fallback: false,
            unusableReason: null,
          },
          {
            documentId: "doc-b",
            label: "B",
            publishable: false,
            fallback: false,
            unusableReason: "no_approved_revision",
          },
        ],
      },
      {
        kind: "collection",
        label: "精选",
        spaceId: "space-1",
        collectionId: "col-a",
        archivedSpace: false,
        documents: [
          {
            documentId: "doc-a",
            label: "A",
            publishable: true,
            fallback: false,
            unusableReason: null,
          },
        ],
      },
    ],
  } as SiteNavigationResolution;
  const map = indexResolved(resolution);
  assert.equal(map.get("gen-1")?.documentId, "doc-a");
  const conflicts = conflictsByNode(resolution);
  assert.deepEqual(conflicts.get("gen-1"), ["/col/doc-a"]);
  assert.deepEqual(conflicts.get("px"), ["/col/doc-a"]);
  assert.equal(lostByNode(resolution).get("c9")?.reason, "outside_sources");
  const palette = paletteDocuments(resolution);
  assert.equal(palette.length, 2, "doc-a appears once across both scopes");
  assert.deepEqual(palette[0]?.sources, ["指南", "精选"]);
  assert.equal(palette[1]?.unusableReason, "no_approved_revision");
});

test("P3-T003 / P2-T069: slugify transliterates Chinese titles to pinyin and falls back to readable placeholders", () => {
  assert.equal(slugify("Getting Started", "g"), "Getting-Started");
  assert.equal(slugify("指南 指南", "page"), "zhi-nan-zhi-nan");
  assert.equal(slugify("如何创建过程", "page"), "ru-he-chuang-jian-guo-cheng");
  assert.equal(slugify("测试文档 v2", "page"), "ce-shi-wen-dang-v2");
  assert.equal(slugify("🚀✨", "page"), "page");
  assert.equal(slugify("", "page"), "page");
  assert.ok(!slugify("", "x").includes("/"));
  for (const title of ["如何创建过程", "指南 指南", "API 文档 v2", "🚀✨"]) {
    const route = `/${slugify(title, "page")}-1`;
    assert.match(route, ROUTE_PATTERN, `route must match contract: ${route}`);
    assert.ok(!route.includes("d_"), `route must not expose doc id: ${route}`);
  }
});

test("P2-T069: resolveCollectionScopeLabel prefers readable space and collection names", () => {
  const resolution = {
    siteId: "s",
    projectId: "p",
    defaultLocale: "zh-CN",
    fallbackLocale: null,
    missingLocalePolicy: "hide",
    productVersionId: null,
    nodes: [],
    conflicts: [],
    lostSources: [],
    archivedSpaces: [],
    available: [
      {
        kind: "space",
        label: "用户指南",
        spaceId: "s_abc123",
        collectionId: null,
        archivedSpace: false,
        documents: [],
      },
    ],
  } as SiteNavigationResolution;

  assert.equal(
    resolveCollectionScopeLabel(
      "s_abc123",
      "c_def456",
      resolution,
      { s_abc123: [{ id: "c_def456", name: "快速开始" }] },
      [],
    ),
    "用户指南 / 快速开始",
  );
  assert.equal(
    resolveCollectionScopeLabel("s_archived", "c_unknown", resolution, {}, [
      { id: "s_archived", name: "归档空间" },
    ]),
    "归档空间",
  );
  assert.equal(
    resolveCollectionScopeLabel("s_missing", "c_missing", resolution, {}, []),
    null,
  );
});
