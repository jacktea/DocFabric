import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

test("P2-T069: publication panels invert visual hierarchy to sequence/time/status and hide exposed snapshot/build IDs", () => {
  const pubTab = readAdminSrc("components/sites/SitePublicationTab.tsx");
  assert.match(pubTab, /chronologicalIndexMap/);
  assert.match(pubTab, /快照 #/);
  assert.doesNotMatch(pubTab, /<CopyableId\b/);
  assert.doesNotMatch(pubTab, /shortId\(snapshot\.publicationId/);
  assert.doesNotMatch(
    pubTab,
    /\{activePublication \?\? "尚无激活的发布版本"\}/,
  );

  const buildPanel = readAdminSrc("components/sites/PublicationBuildPanel.tsx");
  assert.match(buildPanel, /chronologicalIndexMap/);
  assert.match(buildPanel, /构建 #/);
  assert.match(buildPanel, /<CopyableId\b/);
  assert.match(buildPanel, /label="制品 SHA-256"/);
  assert.doesNotMatch(buildPanel, /shortId\(item\.buildId/);
  assert.doesNotMatch(buildPanel, /SHA-256 \{current\.artifact\.sha256\}/);

  const historyPanel = readAdminSrc(
    "components/sites/PublicationHistoryPanel.tsx",
  );
  assert.match(historyPanel, /构建于 \{buildTime\}/);
  assert.match(historyPanel, /快照创建于 \{snapshotTime\}/);
  assert.match(historyPanel, /<CopyableId\b/);
  assert.doesNotMatch(historyPanel, /shortId\(item\.build\.buildId/);
  assert.doesNotMatch(
    historyPanel,
    /Publication \{history\.currentPublicationId/,
  );

  const activationPanel = readAdminSrc(
    "components/sites/PublicationActivationPanel.tsx",
  );
  assert.match(activationPanel, /formatSnapshotPrefix/);
  assert.doesNotMatch(activationPanel, /<CopyableId\b/);
});

test("P2-T069: site preview, management, theme, sources and overview remove raw ID concatenation", () => {
  const previewTab = readAdminSrc("components/sites/SitePreviewTab.tsx");
  assert.match(previewTab, /<CopyableId\b/);
  assert.doesNotMatch(
    previewTab,
    /当前线上发布 \$\{site\.value\.currentPublicationId/,
  );
  assert.doesNotMatch(previewTab, /navigator\.clipboard\.writeText/);
  assert.doesNotMatch(previewTab, /已创建构建 \{build\.buildId\}/);

  const siteMgmt = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(siteMgmt, /<CopyableId\b/);
  assert.doesNotMatch(siteMgmt, /resolvedProductVersion/);

  const themeTab = readAdminSrc("components/sites/SiteThemeTab.tsx");
  assert.match(themeTab, /<CopyableId\b/);
  assert.doesNotMatch(
    themeTab,
    /与线上发布版本 \$\{resolution\.activePublicationId\}/,
  );

  const sourcesTab = readAdminSrc("components/sites/SiteSourcesTab.tsx");
  assert.match(sourcesTab, /formatTruncatedId/);
  assert.doesNotMatch(sourcesTab, /productVersionId/);

  const overview = readAdminSrc("components/overview/ProjectOverviewView.tsx");
  assert.match(overview, /<CopyableId\b/);
  assert.doesNotMatch(overview, /Publication #/);
  assert.doesNotMatch(
    overview,
    /\{slot\.site\.currentPublicationId \?\? "尚无当前发布版本"\}/,
  );
});

test("P2-T069: SiteNavigationTab removes doc.documentId slug fallback and raw nodeId/spaceId/rootNodeId labels", () => {
  const navTab = readAdminSrc("components/sites/SiteNavigationTab.tsx");
  assert.doesNotMatch(navTab, /slugify\(doc\.label,\s*doc\.documentId\)/);
  assert.match(navTab, /slugify\(doc\.label,\s*"page"\)/);
  assert.match(navTab, /resolveSubtreeScopeLabel/);
  assert.match(navTab, /<CopyableId\b/);
  assert.doesNotMatch(
    navTab,
    /\{kindLabel\(selectedNode\.kind\)\} · \{selectedNode\.nodeId\}/,
  );
  assert.doesNotMatch(navTab, /ID: \{selectedNode\.documentId\}/);
  assert.doesNotMatch(
    navTab,
    /引用范围：\{selectedNode\.spaceId\} \/\s*\{selectedNode\.rootNodeId\}/,
  );
  assert.doesNotMatch(navTab, /文档：\{generatedChildSelected\.documentId\}/);
});
