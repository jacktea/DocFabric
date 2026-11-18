import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSequenceMap,
  chronologicalIndexMap,
  formatBuildPrefix,
  formatSnapshotPrefix,
  issueLabel,
  manifestOutline,
  snapshotKey,
  snapshotSequenceMap,
  summaryRows,
} from "../components/sites/sitePublications.ts";
import type { PublicationSnapshotDetail } from "../services/siteService.ts";

const summary = {
  rawReferences: 7,
  dedupedCandidates: 5,
  visible: 4,
  fallback: 1,
  hidden: 6,
  hiddenMissingLocale: 4,
  hiddenNoApprovedRevision: 1,
  excludedVersionMismatch: 1,
  excludedArchivedVariant: 0,
  archivedSpaces: 1,
  navDroppedPages: 3,
  navigationTrees: 2,
  snippets: 1,
  assets: 1,
};

test("summary rows expose every stored counter verbatim", () => {
  const rows = summaryRows(summary);
  assert.equal(rows.length, 14);
  const byLabel = new Map(rows.map((row) => [row.label, row.value]));
  assert.equal(byLabel.get("可见文档"), 4);
  assert.equal(byLabel.get("其中显式回退"), 1);
  assert.equal(byLabel.get("隐藏记录"), 6);
  assert.equal(byLabel.get("导航丢弃页面"), 3);
  assert.equal(
    rows.every((row) => row.hint.length > 0),
    true,
  );
});

test("issue labels map the closed pointer vocabulary and never drop unknowns", () => {
  assert.match(issueLabel("/accessMode", "inconsistent"), /受限/);
  assert.match(issueLabel("/fallbackLocale", "inconsistent"), /默认语言/);
  assert.match(
    issueLabel("/documents/doc_9/audience", "inconsistent"),
    /doc_9.*风险确认/,
  );
  assert.match(
    issueLabel("/documents/doc_1/blocks/b2", "inconsistent"),
    /doc_1.*b2/,
  );
  assert.equal(
    issueLabel("/unknown/pointer", "invalid"),
    "/unknown/pointer（invalid）",
  );
});

test("snapshot keys stay in the idempotency-key shape across sites", () => {
  const key = snapshotKey("site_ABC-123", 42);
  assert.match(key, /^[A-Za-z0-9_-]{16,128}$/);
  assert.equal(snapshotKey("site_ABC-123", 42), key);
  assert.notEqual(snapshotKey("site_ABC-123", 43), key);
});

test("manifest outline reads only real manifest fields", () => {
  const detail = {
    publicationId: "pub-1",
    siteId: "site-1",
    projectId: "project-1",
    createdByUserId: "user-1",
    createdAt: "2026-10-24T00:00:00Z",
    summary,
    effectiveTheme: {
      brandPrimary: "#4338CA",
      pageBackground: "#FFFFFF",
      bodyText: "#1E293B",
      bodyLink: "#4338CA",
      sidebarBackground: "#F8FAFC",
      mutedText: "#64748B",
      borderDivider: "#E2E8F0",
      containerBackground: "#F1F5F9",
    },
    manifest: {
      schema: "publication",
      version: 1,
      publicationId: "pub-1",
      site: {
        siteId: "site-1",
        projectId: "project-1",
        name: "Help",
        access: { mode: "public" },
      },
      theme: { name: "help-center", tokens: {} },
      locales: {
        default: "en",
        targets: ["en", "zh-CN"],
        missingTranslation: "hide",
      },
      productVersion: null,
      navigation: [{ targetLocale: "en", items: [] }],
      documents: [
        { documentId: "b", route: "/en/b" },
        { documentId: "a", route: "/en/a" },
      ],
      snippets: [],
      faqs: [],
      apis: [],
      assets: [],
      resolution: { hidden: [], archivedSpaces: [] },
    },
  } as unknown as PublicationSnapshotDetail;
  const outline = manifestOutline(detail);
  assert.equal(outline.documents, 2);
  assert.equal(outline.navigation, 1);
  assert.deepEqual(outline.locales, ["en", "zh-CN"]);
  assert.deepEqual(outline.routes, ["/en/a", "/en/b"]);
});

test("P2-T069: chronologicalIndexMap assigns 1-based sequence numbers by createdAt regardless of random ID order", () => {
  const items = [
    { id: "pub_zzz", createdAt: "2026-11-18T10:02:00Z" },
    { id: "pub_aaa", createdAt: "2026-11-18T10:03:00Z" },
    { id: "pub_mmm", createdAt: "2026-11-18T10:01:00Z" },
  ];
  const map = chronologicalIndexMap(items, (item) => item.id);
  assert.equal(map.get("pub_mmm"), 1);
  assert.equal(map.get("pub_zzz"), 2);
  assert.equal(map.get("pub_aaa"), 3);

  const tied = [
    { id: "bld_b", createdAt: "2026-11-18T10:00:00Z" },
    { id: "bld_a", createdAt: "2026-11-18T10:00:00Z" },
  ];
  const tiedMap = chronologicalIndexMap(tied, (item) => item.id);
  assert.equal(tiedMap.get("bld_a"), 1);
  assert.equal(tiedMap.get("bld_b"), 2);
});

test("P2-T070: snapshotSequenceMap and buildSequenceMap prioritize server sequence numbers over list fallback", () => {
  const snapshots = [
    {
      publicationId: "pub_single_page",
      snapshotNo: 5,
      createdAt: "2026-11-18T12:00:00Z",
    },
    {
      publicationId: "pub_legacy",
      createdAt: "2026-11-18T11:00:00Z",
    },
  ];
  const snapFallback = chronologicalIndexMap(
    snapshots,
    (item) => item.publicationId,
  );
  const snapResolved = snapshotSequenceMap(snapshots, snapFallback);
  assert.equal(snapFallback.get("pub_single_page"), 2);
  assert.equal(snapResolved.get("pub_single_page"), 5);
  assert.equal(snapResolved.get("pub_legacy"), 1);
  assert.equal(
    formatSnapshotPrefix(snapResolved.get("pub_single_page")),
    "快照 #5",
  );
  assert.equal(formatSnapshotPrefix(undefined), "快照");

  const builds = [
    {
      buildId: "bld_retry_4",
      buildNo: 4,
      createdAt: "2026-11-18T12:05:00Z",
    },
    {
      buildId: "bld_legacy",
      createdAt: "2026-11-18T11:05:00Z",
    },
  ];
  const buildFallback = chronologicalIndexMap(builds, (item) => item.buildId);
  const buildResolved = buildSequenceMap(builds, buildFallback);
  assert.equal(buildResolved.get("bld_retry_4"), 4);
  assert.equal(buildResolved.get("bld_legacy"), 1);
  assert.equal(formatBuildPrefix(buildResolved.get("bld_retry_4")), "构建 #4");
  assert.equal(formatBuildPrefix(null), "构建");
});
