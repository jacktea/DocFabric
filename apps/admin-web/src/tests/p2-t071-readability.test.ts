import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { fixtureGovernanceHealth } from "../fixtures/governanceFixture.ts";
import { FixtureSearchService } from "../services/searchService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T071: Core hydrated display fields and removed-member fallback are wired across admin views", () => {
  const siteMgmt = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(siteMgmt, /ownerDisplayName/);
  assert.match(siteMgmt, /deactivatedByDisplayName/);
  assert.match(siteMgmt, /已移除成员/);
  assert.match(siteMgmt, /<CopyableId\b/);

  const accessTab = readAdminSrc("components/sites/SiteAccessTab.tsx");
  assert.match(accessTab, /confirmedByDisplayName/);
  assert.match(accessTab, /已移除成员/);

  const historyPanel = readAdminSrc(
    "components/sites/PublicationHistoryPanel.tsx",
  );
  assert.match(historyPanel, /createdByDisplayName/);
  assert.match(historyPanel, /已移除成员/);

  const revisionReview = readAdminSrc("components/editor/RevisionReview.tsx");
  assert.match(revisionReview, /actorDisplayName/);
  assert.match(revisionReview, /已移除成员/);

  const sourcesTab = readAdminSrc("components/sites/SiteSourcesTab.tsx");
  assert.match(sourcesTab, /formatTruncatedId/);
  assert.doesNotMatch(
    sourcesTab,
    /<span className="font-mono">\{row\.source\.sourceId\}<\/span>/,
  );

  const searchView = readAdminSrc("components/search/ProjectSearchView.tsx");
  assert.match(searchView, /spaceName/);
  assert.match(searchView, /apiDefinitionName/);
  assert.match(searchView, /faqCategoryNames/);
  assert.match(searchView, /applicableProductVersionKeys/);
  assert.match(searchView, /formatTruncatedId/);

  const faqView = readAdminSrc("components/faqs/FaqManagementView.tsx");
  assert.match(faqView, /faqCategoryNames/);

  const docEditor = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.match(docEditor, /targetTitle/);
  assert.match(docEditor, /blockExcerpt/);
  assert.match(docEditor, /不可用或无权访问的目标/);
  assert.match(docEditor, /已移除成员（不在当前成员名册）/);
  assert.match(docEditor, /refTargetNames/);

  const govView = readAdminSrc(
    "components/governance/GovernanceDashboardView.tsx",
  );
  assert.match(govView, /targetTitle/);
  assert.match(govView, /blockExcerpt/);
  assert.match(govView, /不可用或无权访问的目标/);
  assert.match(govView, /已移除成员/);
  assert.doesNotMatch(
    govView,
    /\bmembers\.find\([^)]+\)\?\.displayName\s*\?\?\s*ownerUserId\b/,
  );

  const pubDiag = readAdminSrc(
    "components/sites/PublicationReferenceDiagnostics.tsx",
  );
  assert.match(pubDiag, /sourceTitle/);
  assert.match(pubDiag, /targetTitle/);
  assert.match(pubDiag, /blockExcerpt/);
  assert.match(pubDiag, /不可用或无权访问的目标/);

  const snippetView = readAdminSrc(
    "components/snippets/SnippetManagementView.tsx",
  );
  assert.match(snippetView, /documentTitle/);
  assert.match(snippetView, /blockExcerpt/);
  assert.match(snippetView, /<CopyableId\b/);
  assert.doesNotMatch(
    snippetView,
    /<span className="font-mono">\{ref\.blockId\}<\/span>/,
  );
});

test("P2-T071: fixture health & search preserve target_unavailable mask and provide readable labels", async () => {
  const govHealth = fixtureGovernanceHealth("doc-1");
  const wcIssues = govHealth.contexts[0]?.issues ?? [];
  const maskedGov = wcIssues.find(
    (item) => item.reason === "target_unavailable",
  );
  assert.ok(maskedGov);
  assert.equal(maskedGov.targetTitle, null);
  assert.equal(maskedGov.blockExcerpt, null);

  const assetGov = wcIssues.find((item) => item.reason === "asset_missing");
  assert.ok(assetGov?.blockExcerpt);

  const editorSvc = new FixtureEditorService("health-broken");
  await editorSvc.load("doc-1", "zh-CN");
  const editorHealth = await editorSvc.getHealth("doc-1");
  const editorIssues = editorHealth.contexts[0]?.issues ?? [];
  const maskedEditor = editorIssues.find(
    (item) => item.reason === "target_unavailable",
  );
  assert.ok(maskedEditor);
  assert.equal(maskedEditor.targetTitle, null);
  assert.equal(maskedEditor.blockExcerpt, null);

  const searchSvc = new FixtureSearchService();
  const res = await searchSvc.search("proj-1", { q: "" });
  assert.ok(res.items.length > 0);
  const withVersion = res.items.find(
    (item) => (item.applicableProductVersionKeys?.length ?? 0) > 0,
  );
  assert.ok(withVersion);
  const withSpace = res.items.find((item) => Boolean(item.spaceName));
  assert.ok(withSpace);
});
