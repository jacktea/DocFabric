import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

const P2_T057_MIGRATED_FILES = [
  "App.tsx",
  "components/auth/ForcePasswordChange.tsx",
  "components/auth/LoginPage.tsx",
  "components/layout/NavigationDrawer.tsx",
  "components/layout/OrgSidebar.tsx",
  "components/layout/OrgSwitcherPopover.tsx",
  "components/layout/ProjectSidebar.tsx",
  "components/layout/ProjectSwitcherPopover.tsx",
  "components/layout/ThemeSwitcher.tsx",
  "components/layout/TopBar.tsx",
  "components/layout/UserMenu.tsx",
  "components/shell/ProjectAppShell.tsx",
  "components/shell/WorkspaceSlot.tsx",
  "components/hub/CreateProjectModal.tsx",
  "components/hub/ProjectCard.tsx",
  "components/hub/ProjectFilterToolbar.tsx",
  "components/hub/ProjectHub.tsx",
  "components/onboarding/OnboardingPanel.tsx",
  "components/search/HighlightText.tsx",
  "components/search/ProjectQuickSearch.tsx",
  "components/search/ProjectSearchView.tsx",
];

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T057: all migrated shell/hub/auth/onboarding/search files eliminate legacy UI shims and hardcoded palette classes", () => {
  const legacyShimPattern =
    /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|theme\/(?:ThemeProvider|consoleThemes))/;
  const legacyCssPattern =
    /\b(?:console-panel|console-button|console-input|console-nav-item|console-sidebar|console-count|console-muted|bg-slate-|text-slate-|border-slate-|bg-brand-|text-brand-|border-brand-|bg-rose-|text-rose-|indigo-\d+)\b/;

  for (const relPath of P2_T057_MIGRATED_FILES) {
    const src = readAdminSrc(relPath);
    assert.doesNotMatch(
      src,
      legacyShimPattern,
      `${relPath} must not import legacy UI/theme compatibility shims`,
    );
    assert.doesNotMatch(
      src,
      legacyCssPattern,
      `${relPath} must use @docfabric/ui semantic tokens instead of legacy console/slate/brand/rose/indigo classes`,
    );
  }
});

test("P2-T057: Hub never fabricates 0 project count when loading/error; App & Search guard async race conditions", () => {
  const hubSrc = readAdminSrc("components/hub/ProjectHub.tsx");
  assert.match(hubSrc, /loading\s*\?\s*"加载中"\s*:\s*error\s*\?\s*"未就绪"/);
  assert.match(hubSrc, /metricsReady\s*=\s*!loading\s*&&\s*!error/);

  const appSrc = readAdminSrc("AppRoot.tsx");
  assert.match(appSrc, /hubLoadSeqRef/);
  assert.match(appSrc, /enterProjectSeqRef/);
  assert.match(
    appSrc,
    /projects:\s*loading\s*\|\|\s*hubError\s*\?\s*undefined/,
  );

  const searchViewSrc = readAdminSrc("components/search/ProjectSearchView.tsx");
  assert.match(searchViewSrc, /new AbortController\(\)/);
  assert.match(searchViewSrc, /pendingController\.current\?\.abort\(\)/);
  assert.match(searchViewSrc, /latestSearch\.current/);
});

test("P2-T057: auth screens never persist credentials in Web Storage and quick search keeps inline desktop + dialog mobile layout", () => {
  for (const authFile of [
    "components/auth/LoginPage.tsx",
    "components/auth/ForcePasswordChange.tsx",
    "components/layout/UserMenu.tsx",
  ]) {
    const src = readAdminSrc(authFile);
    assert.doesNotMatch(
      src,
      /localStorage|setItem\(["'][^"']*password|setItem\(["'][^"']*token/i,
      `${authFile} must never store credentials in localStorage/sessionStorage`,
    );
  }

  const quickSearchSrc = readAdminSrc(
    "components/search/ProjectQuickSearch.tsx",
  );
  assert.match(quickSearchSrc, /role="search"/);
  assert.match(quickSearchSrc, /role="region"/);
  assert.match(quickSearchSrc, /DialogContent/);
  assert.doesNotMatch(quickSearchSrc, /CommandDialog|⌘K/);
});
