import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOSED_SOURCE_KINDS,
  SOURCE_KINDS,
  funnelRows,
  kindLabel,
  scopeLabel,
  sourceRowSummary,
  sourcesEqual,
} from "../components/sites/siteSources.ts";
import type {
  SiteSourceResolution,
  SiteSourceResolutionEntry,
  SiteSource,
} from "../services/siteService.ts";

function entry(
  over: Partial<SiteSourceResolutionEntry>,
): SiteSourceResolutionEntry {
  return {
    kind: "space",
    label: "用户指南",
    spaceId: "space-1",
    collectionId: null,
    candidates: 4,
    archivedSpace: false,
    ...over,
  };
}

test("P5-T004: FAQ categories are an independent source; API stays closed", () => {
  assert.deepEqual(
    SOURCE_KINDS.map((k) => k.kind),
    ["space", "collection", "faq_category"],
  );
  assert.deepEqual(CLOSED_SOURCE_KINDS, [
    { label: "API 定义", note: "Phase 6 开放" },
  ]);
  assert.equal(kindLabel("space"), "知识空间");
  assert.equal(kindLabel("collection"), "空间内集合");
  assert.equal(kindLabel("faq_category"), "FAQ 分类");
});

test("P5-T004: FAQ category scope is never rendered as a Space scope", () => {
  const label = scopeLabel(
    {
      kind: "faq_category",
      spaceId: null,
      collectionId: null,
      categoryId: "fct-1",
    },
    () => undefined,
    () => undefined,
    (id) => (id === "fct-1" ? "登录与认证" : undefined),
  );
  assert.equal(label, "独立 FAQ 分类 · 登录与认证");
  assert.equal(
    sourceRowSummary(
      entry({
        kind: "faq_category",
        spaceId: null,
        categoryId: "fct-1",
        archivedCategory: true,
      }),
    ),
    "归档 FAQ 分类 · 已从解析排除",
  );
});

test("P3-T002: scope labels resolve Space and Collection names without inventing scopes", () => {
  const names = new Map([
    ["space-1", "用户指南"],
    ["col-1", "管理员指南"],
  ]);
  const spaceName = (id: string) => names.get(id);
  const collectionName = (id: string) => names.get(id);
  assert.equal(
    scopeLabel(
      { kind: "space", spaceId: "space-1", collectionId: null },
      spaceName,
      collectionName,
    ),
    "用户指南",
  );
  assert.equal(
    scopeLabel(
      { kind: "collection", spaceId: "space-1", collectionId: "col-1" },
      spaceName,
      collectionName,
    ),
    "用户指南 / 管理员指南",
  );
  // Unknown names fall back to the raw id — never a fabricated title.
  assert.equal(
    scopeLabel(
      { kind: "collection", spaceId: "space-x", collectionId: "col-x" },
      spaceName,
      collectionName,
    ),
    "space-x / col-x",
  );
});

test("P3-T002: archived Spaces resolve to zero candidates and say so loudly", () => {
  assert.match(
    sourceRowSummary(entry({ archivedSpace: true, candidates: 0 })),
    /归档空间 · 已从解析排除/,
  );
  assert.equal(sourceRowSummary(entry({ candidates: 12 })), "12 候选");
});

function resolution(over: Partial<SiteSourceResolution>): SiteSourceResolution {
  return {
    siteId: "site-1",
    projectId: "project-1",
    defaultLocale: "en",
    fallbackLocale: null,
    missingLocalePolicy: "hide",
    productVersionId: null,
    rawReferences: 5,
    dedupedCandidates: 4,
    archivedSpaces: [],
    sources: [
      entry({ candidates: 4 }),
      entry({ kind: "collection", collectionId: "col-1", candidates: 1 }),
    ],
    locales: [
      {
        target: "en",
        usable: 3,
        fallback: 0,
        hiddenMissingLocale: 0,
        hiddenNoApprovedRevision: 1,
        excludedVersionMismatch: 0,
        excludedArchivedVariant: 0,
      },
      {
        target: "zh-CN",
        usable: 2,
        fallback: 1,
        hiddenMissingLocale: 2,
        hiddenNoApprovedRevision: 0,
        excludedVersionMismatch: 0,
        excludedArchivedVariant: 0,
      },
    ],
    ...over,
  };
}

test("P3-T002: funnel rows keep hide vs fallback distinguishable and every fallback counted", () => {
  const rows = funnelRows(resolution({}));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].fallbackPolicy, false);
  assert.equal(rows[0].fallback, 0);
  assert.equal(rows[1].fallbackPolicy, false);
  assert.equal(rows[1].fallback, 1);
  // Under the fallback policy the same numbers are explicitly marked.
  const fb = funnelRows(
    resolution({ missingLocalePolicy: "fallback", fallbackLocale: "en" }),
  );
  assert.equal(fb[1].fallbackPolicy, true);
  assert.equal(fb[1].fallback, 1);
  assert.equal(fb[1].usable, 2);
  // The funnel is exhaustive per locale: usable (fallback included) plus the
  // hidden/excluded buckets equals the deduplicated candidate union.
  for (const row of fb) {
    const total =
      row.usable +
      row.hiddenMissingLocale +
      row.hiddenNoApprovedRevision +
      row.excludedVersionMismatch +
      row.excludedArchivedVariant;
    assert.equal(total, 4);
  }
});

test("P3-T002: dirty comparison is order- and shape-sensitive on the wire payload", () => {
  const a: SiteSource[] = [
    { kind: "space", label: "A", spaceId: "s1", collectionId: null },
    { kind: "collection", label: "B", spaceId: "s1", collectionId: "c1" },
  ];
  assert.ok(sourcesEqual(a, structuredClone(a)));
  assert.ok(!sourcesEqual(a, [...a].reverse()));
  assert.ok(
    !sourcesEqual(a, [
      { kind: "space", label: "A", spaceId: "s1", collectionId: null },
      { kind: "collection", label: "B", spaceId: "s1", collectionId: null },
    ]),
  );
});
