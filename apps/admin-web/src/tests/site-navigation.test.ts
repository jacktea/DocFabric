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
  importSpaceTreeToNavigation,
  indexResolved,
  insertNode,
  conflictsByNode,
  lostByNode,
  makeSubtree,
  makeGroup,
  makePage,
  moveNode,
  nextNavigationNodeId,
  paletteDocuments,
  removeNode,
  resolveSubtreeScopeLabel,
  setNodeLocaleLabel,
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
  // A subtree's children stay generated: it never becomes a manual parent.
  const withSubtree = [
    makeSubtree("c1", "子树", "/c", "space-1", "node-a"),
    page("d", "/d", "doc-d"),
  ];
  assert.equal(
    moveNode(withSubtree, "d", "indent")[0]?.children,
    null,
    "subtree references cannot own manual children",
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
    rootNodeId: null,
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
  const subtree = makeSubtree("c1", "子树", "/col", "space-1", "node-a");
  const resolvedNode = resolved({
    kind: "subtree",
    nodeId: "c1",
    documentId: null,
    rootNodeId: "node-a",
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
  const manual = convertToManual(subtree, resolvedNode, () => `m${++seq}`);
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
    subtree,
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
    nodes: [
      resolved({
        nodeId: "c1",
        kind: "subtree",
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
        rootNodeId: "node-9",
        reason: "outside_sources",
      },
    ],
    archivedSpaces: ["space-9"],
    available: [
      {
        kind: "space",
        label: "指南",
        spaceId: "space-1",
        rootNodeId: null,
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
        kind: "subtree",
        label: "精选",
        spaceId: "space-1",
        rootNodeId: "node-a",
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

test("P2-T069: resolveSubtreeScopeLabel prefers readable space and subtree names", () => {
  const resolution = {
    siteId: "s",
    projectId: "p",
    defaultLocale: "zh-CN",
    fallbackLocale: null,
    missingLocalePolicy: "hide",
    nodes: [],
    conflicts: [],
    lostSources: [],
    archivedSpaces: [],
    available: [
      {
        kind: "space",
        label: "用户指南",
        spaceId: "s_abc123",
        rootNodeId: null,
        archivedSpace: false,
        documents: [],
      },
    ],
  } as SiteNavigationResolution;

  assert.equal(
    resolveSubtreeScopeLabel(
      "s_abc123",
      "n_def456",
      resolution,
      { s_abc123: [{ id: "n_def456", name: "快速开始" }] },
      [],
    ),
    "用户指南 / 快速开始",
  );
  assert.equal(
    resolveSubtreeScopeLabel("s_archived", "n_unknown", resolution, {}, [
      { id: "s_archived", name: "归档空间" },
    ]),
    "归档空间",
  );
  assert.equal(
    resolveSubtreeScopeLabel("s_missing", "n_missing", resolution, {}, []),
    null,
  );
});

test("importSpaceTreeToNavigation preserves space hierarchy, prunes empty folders, flattens >4 depth and dedups on append", () => {
  let seq = 0;
  const nextId = () => `imp-${++seq}`;
  const spaceNodes = [
    {
      nodeId: "f_empty",
      kind: "folder" as const,
      parentNodeId: null,
      position: 1,
      name: "空目录",
      slug: "empty",
    },
    {
      nodeId: "d_preface",
      kind: "document" as const,
      parentNodeId: null,
      position: 2,
      displayTitle: "序言",
      slug: "xu-yan",
      documentId: "d_preface",
    },
    {
      nodeId: "f_arch",
      kind: "folder" as const,
      parentNodeId: null,
      position: 3,
      name: "核心章节",
      slug: "arch",
    },
    {
      nodeId: "d_part1",
      kind: "document" as const,
      parentNodeId: "f_arch",
      position: 1,
      displayTitle: "第一部分",
      slug: "part-1",
      documentId: "d_part1",
    },
    {
      nodeId: "d_ch1",
      kind: "document" as const,
      parentNodeId: "d_part1",
      position: 1,
      displayTitle: "1 什么是设计",
      slug: "ch-1",
      documentId: "d_ch1",
    },
    {
      nodeId: "d_ch1_deep",
      kind: "document" as const,
      parentNodeId: "d_ch1",
      position: 1,
      displayTitle: "1.1 小节",
      slug: "ch-1-1",
      documentId: "d_ch1_deep",
    },
    {
      nodeId: "d_ch1_too_deep",
      kind: "document" as const,
      parentNodeId: "d_ch1_deep",
      position: 1,
      displayTitle: "1.1.1 深层节点",
      slug: "ch-1-1-1",
      documentId: "d_ch1_too_deep",
    },
  ];

  const manual = importSpaceTreeToNavigation({
    spaceId: "s_clean",
    spaceNodes,
    existingNodes: [],
    resolved: [],
    mode: "manual",
    merge: "replace",
    nextId,
  });
  assert.equal(manual.addedCount, 6);
  assert.equal(manual.flattenedCount, 1);
  assert.equal(treeDepth(manual.nodes), MAX_NAVIGATION_DEPTH);
  assert.deepEqual(draftIssues(manual.nodes), []);
  // Empty folder is pruned; d_preface comes first, f_arch second.
  assert.equal(manual.nodes.length, 2);
  assert.equal(manual.nodes[0]?.documentId, "d_preface");
  assert.equal(manual.nodes[1]?.kind, "group");
  assert.equal(manual.nodes[1]?.label, "核心章节");

  // Append mode skips already-imported docs and imports new ones without conflict.
  const appended = importSpaceTreeToNavigation({
    spaceId: "s_clean",
    spaceNodes: [
      ...spaceNodes,
      {
        nodeId: "d_epilogue",
        kind: "document" as const,
        parentNodeId: null,
        position: 4,
        displayTitle: "结语",
        slug: "epilogue",
        documentId: "d_epilogue",
      },
    ],
    existingNodes: manual.nodes,
    resolved: [],
    mode: "manual",
    merge: "append",
    nextId,
  });
  assert.equal(appended.addedCount, 1);
  assert.equal(appended.skippedDuplicates, 5);
  assert.ok(appended.nodes.some((n) => n.documentId === "d_epilogue"));

  // Subtree mode imports root items as dynamic subtree nodes.
  const sub = importSpaceTreeToNavigation({
    spaceId: "s_clean",
    spaceNodes,
    existingNodes: [],
    resolved: [],
    mode: "subtree",
    merge: "replace",
    nextId,
  });
  assert.equal(sub.addedCount, 2);
  assert.ok(sub.nodes.every((n) => n.kind === "subtree"));
  assert.deepEqual(draftIssues(sub.nodes), []);
});

test("setNodeLocaleLabel sets, updates and clears per-locale labels cleanly", () => {
  const base = page("p1", "/guide", "doc-1");
  const withEn = setNodeLocaleLabel(base, "en-US", "Guide");
  assert.deepEqual(withEn.labels, { "en-US": "Guide" });
  const cleared = setNodeLocaleLabel(withEn, "en-US", "   ");
  assert.equal(cleared.labels, undefined);
});

test("importSpaceTreeToNavigation and convertToManual preserve localized folder labels", () => {
  let seq = 0;
  const nextId = () => `loc-${++seq}`;
  const spaceNodes = [
    {
      nodeId: "f_guides",
      kind: "folder" as const,
      parentNodeId: null,
      position: 1,
      name: "快速上手",
      labels: { "en-US": "Quick Start", ja: "クイックスタート" },
      displayTitle: "快速上手",
      slug: "quick-start",
    },
    {
      nodeId: "d_intro",
      kind: "document" as const,
      parentNodeId: "f_guides",
      position: 1,
      displayTitle: "简介",
      slug: "intro",
      documentId: "d_intro",
    },
  ];

  // Site default zh-CN matches Space default zh-CN -> label uses 快速上手, labels keeps en-US & ja.
  const manualSameDefault = importSpaceTreeToNavigation({
    spaceId: "s_1",
    siteDefaultLocale: "zh-CN",
    spaceDefaultLocale: "zh-CN",
    spaceNodes,
    existingNodes: [],
    resolved: [],
    mode: "manual",
    merge: "replace",
    nextId,
  });
  assert.equal(manualSameDefault.nodes[0]?.kind, "group");
  assert.equal(manualSameDefault.nodes[0]?.label, "快速上手");
  assert.deepEqual(manualSameDefault.nodes[0]?.labels, {
    "en-US": "Quick Start",
    ja: "クイックスタート",
  });

  // Site default en-US differs from Space default zh-CN -> label switches to Quick Start, labels keeps zh-CN & ja.
  const subtreeDiffDefault = importSpaceTreeToNavigation({
    spaceId: "s_1",
    siteDefaultLocale: "en-US",
    spaceDefaultLocale: "zh-CN",
    spaceNodes,
    existingNodes: [],
    resolved: [],
    mode: "subtree",
    merge: "replace",
    nextId,
  });
  assert.equal(subtreeDiffDefault.nodes[0]?.kind, "subtree");
  assert.equal(subtreeDiffDefault.nodes[0]?.label, "Quick Start");
  assert.deepEqual(subtreeDiffDefault.nodes[0]?.labels, {
    "zh-CN": "快速上手",
    ja: "クイックスタート",
  });

  // convertToManual carries resolved child folder labels onto generated groups.
  const subNode = makeSubtree("sub-1", "Docs", "/docs", "s_1", "f_root");
  const resolvedSub = resolved({
    nodeId: "sub-1",
    kind: "subtree",
    children: [
      resolved({
        nodeId: "gen-f",
        kind: "group",
        label: "快速上手",
        labels: { "en-US": "Quick Start" },
        route: "/docs/quick-start",
        children: [
          resolved({
            nodeId: "gen-d",
            kind: "page",
            label: "简介",
            route: "/docs/intro",
            documentId: "d_intro",
          }),
        ],
      }),
    ],
  });
  const converted = convertToManual(subNode, resolvedSub, nextId);
  assert.deepEqual(converted.children?.[0]?.labels, { "en-US": "Quick Start" });
});

test("nextNavigationNodeId and bulk import produce unique IDs without crypto.randomUUID (plain HTTP LAN)", () => {
  const originalCryptoDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "crypto",
  );
  const originalCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
    },
  });
  try {
    const spaceNodes = Array.from({ length: 150 }, (_, index) => ({
      nodeId: `n_${index}`,
      kind: "document" as const,
      parentNodeId: null,
      position: index + 1,
      displayTitle: `文档 ${index + 1}`,
      slug: `doc-${index + 1}`,
      documentId: `d_${index + 1}`,
    }));
    const imported = importSpaceTreeToNavigation({
      spaceId: "s_lan",
      spaceNodes,
      existingNodes: [],
      resolved: [],
      mode: "manual",
      merge: "replace",
      nextId: nextNavigationNodeId,
    });
    assert.equal(imported.addedCount, 150);
    const ids = flattenNodes(imported.nodes).map((item) => item.node.nodeId);
    assert.equal(ids.length, 150);
    assert.equal(new Set(ids).size, 150);
    for (const id of ids) {
      assert.match(id, /^nav-[0-9a-f]{8}-[0-9a-f]{4}$/);
    }
    assert.deepEqual(draftIssues(imported.nodes), []);
  } finally {
    if (originalCryptoDesc) {
      Object.defineProperty(globalThis, "crypto", originalCryptoDesc);
    } else {
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        value: originalCrypto,
      });
    }
  }
});

test("importSpaceTreeToNavigation allows >200 nodes and counts nested truncated docs accurately", () => {
  const space220 = Array.from({ length: 220 }, (_, i) => ({
    nodeId: `doc_${i + 1}`,
    kind: "document" as const,
    parentNodeId: null,
    position: i + 1,
    displayTitle: `文档 ${i + 1}`,
    slug: `doc-${i + 1}`,
    documentId: `doc_${i + 1}`,
  }));
  let seq = 0;
  const nextId = () => `n_${++seq}`;
  const full = importSpaceTreeToNavigation({
    spaceId: "s_big",
    spaceNodes: space220,
    existingNodes: [],
    resolved: [],
    mode: "manual",
    merge: "replace",
    nextId,
  });
  assert.equal(full.addedCount, 220);
  assert.equal(full.truncatedCount, 0);
  assert.deepEqual(draftIssues(full.nodes), []);

  // Fill existing nodes to MAX_NAVIGATION_NODES so the next parent+children subtree is truncated.
  const existing = Array.from({ length: MAX_NAVIGATION_NODES }, (_, i) =>
    page(`ex_${i}`, `/ex-${i}`, `ex_${i}`),
  );
  const overflow = importSpaceTreeToNavigation({
    spaceId: "s_big",
    spaceNodes: [
      {
        nodeId: "parent",
        kind: "document",
        parentNodeId: null,
        position: 1,
        displayTitle: "第八部分",
        slug: "part-8",
        documentId: "parent",
      },
      {
        nodeId: "ch25",
        kind: "document",
        parentNodeId: "parent",
        position: 1,
        displayTitle: "第 25 章",
        slug: "ch-25",
        documentId: "ch25",
      },
      {
        nodeId: "ch25_1",
        kind: "document",
        parentNodeId: "ch25",
        position: 1,
        displayTitle: "第 25.1 节",
        slug: "ch-25-1",
        documentId: "ch25_1",
      },
    ],
    existingNodes: existing,
    resolved: [],
    mode: "manual",
    merge: "append",
    nextId,
  });
  assert.equal(overflow.addedCount, 0);
  assert.equal(overflow.truncatedCount, 3);

  // Runtime maxNodes override from server is respected by both import and draftIssues.
  const customCap = importSpaceTreeToNavigation({
    spaceId: "s_big",
    spaceNodes: space220.slice(0, 5),
    existingNodes: [],
    resolved: [],
    mode: "manual",
    merge: "replace",
    maxNodes: 2,
    nextId,
  });
  assert.equal(customCap.addedCount, 2);
  assert.equal(customCap.truncatedCount, 3);
  assert.ok(
    draftIssues(
      [page("a", "/a", "a"), page("b", "/b", "b"), page("c", "/c", "c")],
      2,
    ).some((i) => i.message.includes("2 个上限")),
  );
});
