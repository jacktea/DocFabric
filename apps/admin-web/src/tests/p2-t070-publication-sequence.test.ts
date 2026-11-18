import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T070: all site publication views consume server-authoritative snapshotNo / buildNo and preserve CopyableId", () => {
  const pubTab = readAdminSrc("components/sites/SitePublicationTab.tsx");
  assert.match(pubTab, /snapshotSequenceMap/);
  assert.match(pubTab, /currentSnapshotNo/);
  assert.match(pubTab, /<CopyableId\b/);

  const buildPanel = readAdminSrc("components/sites/PublicationBuildPanel.tsx");
  assert.match(buildPanel, /buildSequenceMap/);
  assert.match(buildPanel, /item\.buildNo/);
  assert.match(buildPanel, /<CopyableId\b/);

  const activationPanel = readAdminSrc(
    "components/sites/PublicationActivationPanel.tsx",
  );
  assert.match(
    activationPanel,
    /formatSnapshotPrefix\(\s*snapshot\.snapshotNo/,
  );
  assert.match(activationPanel, /formatBuildPrefix\(\s*candidate\.buildNo/);
  assert.match(
    activationPanel,
    /formatBuildPrefix\(\s*comparison\.targetBuild\.buildNo/,
  );
  assert.match(activationPanel, /<CopyableId\b/);

  const historyPanel = readAdminSrc(
    "components/sites/PublicationHistoryPanel.tsx",
  );
  assert.match(historyPanel, /history\.currentSnapshotNo/);
  assert.match(historyPanel, /history\.currentBuildNo/);
  assert.match(historyPanel, /formatBuildPrefix\(\s*item\.build\.buildNo/);
  assert.match(
    historyPanel,
    /formatSnapshotPrefix\(\s*item\.snapshot\.snapshotNo/,
  );
  assert.match(historyPanel, /<CopyableId\b/);

  const previewTab = readAdminSrc("components/sites/SitePreviewTab.tsx");
  assert.match(previewTab, /currentSnapshotNo/);
  assert.match(previewTab, /preview\.snapshotNo/);
  assert.match(previewTab, /formatBuildPrefix\(\s*build\.buildNo/);

  const themeTab = readAdminSrc("components/sites/SiteThemeTab.tsx");
  assert.match(themeTab, /resolution\.activeSnapshotNo/);

  const siteMgmt = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(siteMgmt, /currentSnapshotNo/);

  const overview = readAdminSrc("components/overview/ProjectOverviewView.tsx");
  assert.match(overview, /currentSnapshotNo/);
  assert.doesNotMatch(overview, /Publication #/);
});
