import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const adminRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(adminRoot, "src");

function collectSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "tests" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSources(full));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const pkg = JSON.parse(readFileSync(join(adminRoot, "package.json"), "utf8"));
for (const section of ["dependencies", "devDependencies"]) {
  for (const dep of Object.keys(pkg[section] ?? {})) {
    if (
      dep === "radix-ui" ||
      dep.startsWith("@radix-ui/") ||
      dep.startsWith("@base-ui/")
    ) {
      throw new Error(
        `apps/admin-web package.json must not directly depend on ${dep}; import shared primitives from @docfabric/ui.`,
      );
    }
  }
}

const directRadixPattern =
  /from\s+["'](?:radix-ui(?:\/[^"']*)?|@radix-ui\/[^"']+|@base-ui\/[^"']+)["']/;
const tanstackImportPattern =
  /from\s+["']@tanstack\/react-table(?:\/[^"']*)?["']/;
const clientRowModelPattern =
  /\b(?:createSortedRowModel|createPaginatedRowModel|createFilteredRowModel|getSortedRowModel|getPaginationRowModel|getFilteredRowModel)\b/;
const legacyShimImportPattern =
  /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|theme\/(?:ThemeProvider|consoleThemes))/;

const migratedPatternFiles = new Set([
  "src/App.tsx",
  "src/components/auth/ForcePasswordChange.tsx",
  "src/components/auth/LoginPage.tsx",
  "src/components/layout/NavigationDrawer.tsx",
  "src/components/layout/OrgSidebar.tsx",
  "src/components/layout/OrgSwitcherPopover.tsx",
  "src/components/layout/ProjectSidebar.tsx",
  "src/components/layout/ProjectSwitcherPopover.tsx",
  "src/components/layout/ThemeSwitcher.tsx",
  "src/components/layout/TopBar.tsx",
  "src/components/layout/UserMenu.tsx",
  "src/components/shell/ProjectAppShell.tsx",
  "src/components/shell/WorkspaceSlot.tsx",
  "src/components/hub/CreateProjectModal.tsx",
  "src/components/hub/ProjectCard.tsx",
  "src/components/hub/ProjectFilterToolbar.tsx",
  "src/components/hub/ProjectHub.tsx",
  "src/components/assets/AssetCleanupControl.tsx",
  "src/components/assets/AssetManagementView.tsx",
  "src/components/assets/AssetPickerModal.tsx",
  "src/components/assets/AssetPreview.tsx",
  "src/components/assets/AssetViewer.tsx",
  "src/components/api/ApiContractOperationsTab.tsx",
  "src/components/api/ApiContractReader.tsx",
  "src/components/api/ApiContractSchemasTab.tsx",
  "src/components/api/ApiContractSecurityTab.tsx",
  "src/components/api/ApiDefinitionChips.tsx",
  "src/components/api/ApiDefinitionDetailView.tsx",
  "src/components/api/ApiDefinitionManagementView.tsx",
  "src/components/api/ApiDefinitionRevisionsTab.tsx",
  "src/components/api/ImportRevisionDialog.tsx",
  "src/components/onboarding/OnboardingPanel.tsx",
  "src/components/search/HighlightText.tsx",
  "src/components/search/ProjectQuickSearch.tsx",
  "src/components/search/ProjectSearchView.tsx",
  "src/components/identity/ApiTokensView.tsx",
  "src/components/identity/IdentityIntegration.tsx",
  "src/components/members/MembersPermissionsView.tsx",
  "src/components/organizations/OrganizationMembersView.tsx",
  "src/components/organizations/OrganizationSettings.tsx",
  "src/components/teams/TeamsHub.tsx",
  "src/components/versions/VersionManagementView.tsx",
  "src/components/dev/ShowcasePatternsSection.tsx",
  "src/components/faqs/CreateFaqModal.tsx",
  "src/components/faqs/FaqManagementView.tsx",
  "src/components/faqs/faqList.ts",
  "src/components/snippets/CreateSnippetModal.tsx",
  "src/components/snippets/SnippetManagementView.tsx",
  "src/components/snippets/SnippetBodyPreview.tsx",
  "src/components/sites/PublicationActivationPanel.tsx",
  "src/components/sites/PublicationBuildPanel.tsx",
  "src/components/sites/PublicationHistoryPanel.tsx",
  "src/components/sites/PublicationReferenceDiagnostics.tsx",
  "src/components/sites/PreviewReader.tsx",
  "src/components/sites/SiteAccessTab.tsx",
  "src/components/sites/SiteManagementView.tsx",
  "src/components/sites/SiteNavigationTab.tsx",
  "src/components/sites/SitePreviewTab.tsx",
  "src/components/sites/SitePublicationTab.tsx",
  "src/components/sites/SiteSourcesTab.tsx",
  "src/components/sites/SiteThemeTab.tsx",
  "src/components/snippets/SnippetEditorView.tsx",
  "src/components/faqs/FaqEditorView.tsx",
  "src/components/editor/useInlineDocumentLinks.tsx",
  "src/components/editor/useCrossSiteDocumentLinks.tsx",
  "src/components/editor/EditorProperties.tsx",
  "src/components/editor/DocumentReferencePicker.tsx",
  "src/components/editor/DocumentEditor.tsx",
  "src/components/editor/CrossSiteDocumentTargetPicker.tsx",
  "src/components/editor/DraftComparison.tsx",
  "src/components/editor/RevisionReview.tsx",
]);

for (const filePath of collectSources(srcRoot)) {
  const rel = relative(adminRoot, filePath).replace(/\\/g, "/");
  const text = readFileSync(filePath, "utf8");
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${rel} directly imports Radix/Base UI; consumers must import UI primitives from @docfabric/ui.`,
    );
  }
  if (
    tanstackImportPattern.test(text) &&
    rel !== "src/components/patterns/TanStackDataTable.tsx"
  ) {
    throw new Error(
      `${rel} directly imports @tanstack/react-table; use components/patterns/TanStackDataTable.tsx.`,
    );
  }
  if (clientRowModelPattern.test(text)) {
    throw new Error(
      `${rel} references client-side TanStack row models; server cursor pagination & sorting must stay server-side.`,
    );
  }
  if (
    (rel.startsWith("src/components/patterns/") ||
      rel.startsWith("src/components/documents/") ||
      migratedPatternFiles.has(rel)) &&
    legacyShimImportPattern.test(text)
  ) {
    throw new Error(
      `${rel} imports a legacy UI compatibility shim; consume @docfabric/ui or components/patterns directly.`,
    );
  }
}

console.log("admin-web UI boundary check passed.");
