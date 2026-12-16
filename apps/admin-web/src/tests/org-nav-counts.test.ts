import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ORG_NAV_ITEMS, PROJECT_NAV_ITEMS } from "../fixtures/mockData.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");

// The Organization sidebar used to print fixture badges ("4", "3", "18 席")
// as if they were live counters, so every Organization showed the same
// numbers. These invariants keep the counters tied to a real read.
test("Organization nav badges are live counts, never fixture constants", () => {
  for (const item of ORG_NAV_ITEMS) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ["icon", "id", "label", "path", "section"],
      `Org nav item ${item.id} must not carry a static badge`,
    );
  }

  const sidebar = fs.readFileSync(
    path.join(repoRoot, "components/layout/OrgSidebar.tsx"),
    "utf8",
  );
  assert.ok(
    sidebar.includes("counts?: OrgNavCounts"),
    "OrgSidebar must accept live Organization counters",
  );
  assert.ok(
    !sidebar.includes("item.badge"),
    "OrgSidebar must render nav counters from props, not fixture fields",
  );
  assert.ok(
    sidebar.includes('counts?.oidc ? "OIDC"'),
    "the integration marker must follow the configured identity provider",
  );

  const app = fs.readFileSync(path.join(repoRoot, "AppRoot.tsx"), "utf8");
  assert.ok(
    app.includes("orgFilteredHub.length"),
    "the project badge must come from the loaded Organization project list",
  );
  assert.ok(
    !app.includes("projects: orgFilteredHub.length"),
    "the project badge must not claim a count while the read is in flight or failed",
  );
  // P8-T016: one aggregate read replaces pageTotal fan-out over the member and
  // team directories; the OIDC marker follows counts.oidcConfigured.
  assert.ok(
    app.includes("getOrganizationCounts") &&
      app.includes("counts.teams") &&
      app.includes("counts.members"),
    "member and team badges must come from GET /organizations/{id}/counts",
  );
  assert.ok(
    app.includes("oidc: counts.oidcConfigured"),
    "the OIDC marker must come from the Organization counts read",
  );
  assert.ok(
    !app.includes("memberDirectory.listMembers") &&
      !app.includes("teamDirectory.listTeams"),
    "a sidebar badge must not page through the full member/team directories",
  );
});

test("Project nav counts are read from a list, never from fixtures", () => {
  for (const item of PROJECT_NAV_ITEMS) {
    assert.ok(
      !("count" in item),
      `Project nav item ${item.id} must not carry a fixture count`,
    );
  }

  const sidebar = fs.readFileSync(
    path.join(repoRoot, "components/layout/ProjectSidebar.tsx"),
    "utf8",
  );
  assert.ok(
    sidebar.includes("counts?.[item.id]"),
    "ProjectSidebar must render counts from props",
  );
  assert.ok(
    !sidebar.includes("item.count"),
    "ProjectSidebar must not fall back to fixture counts in demo mode",
  );

  const shell = fs.readFileSync(
    path.join(repoRoot, "components/shell/ProjectAppShell.tsx"),
    "utf8",
  );
  assert.ok(
    !shell.includes("demoNavCounts"),
    "ProjectAppShell must not seed badges from fixtures",
  );
  assert.ok(
    shell.includes("useConsoleServices(demo)") &&
      shell.includes("faqs: consoleServices.faq") &&
      shell.includes("documents: consoleServices.document") &&
      shell.includes("teams: consoleServices.team") &&
      shell.includes("snippets: consoleServices.snippet"),
    "demo mode must read its counts from ConsoleServices container",
  );
  assert.ok(
    shell.includes("project: consoleServices.project") &&
      shell.includes("getProjectCounts") &&
      shell.includes("counts.sites") &&
      shell.includes("counts.faqs"),
    "HTTP badges must come from the single /counts aggregate",
  );
  // P3-T037: the Space badge follows the Space list read, and a successful
  // create refreshes it without leaving the current route.
  assert.ok(
    shell.includes("spaces: consoleServices.space") &&
      shell.includes('case "spaces"') &&
      shell.includes("docfabric:spaces-changed"),
    "the Space badge must come from the Space list and refresh after creation",
  );
  const spaceList = fs.readFileSync(
    path.join(repoRoot, "components/spaces/SpaceListView.tsx"),
    "utf8",
  );
  assert.ok(
    spaceList.includes(
      'dispatchEvent(new CustomEvent("docfabric:spaces-changed"))',
    ),
    "creating a Space must notify the shell counter",
  );
});

test("Content asset badges (FAQ/API/Snippets/Assets/Documents) refresh in place", () => {
  const shell = fs.readFileSync(
    path.join(repoRoot, "components/shell/ProjectAppShell.tsx"),
    "utf8",
  );
  // Every content-asset entry in the sidebar reads an authorized list/total.
  assert.ok(
    shell.includes("snippets: consoleServices.snippet") &&
      shell.includes("countAllSnippets") &&
      shell.includes('case "snippets"'),
    "demo mode still reads the snippet fixture list, not a constant",
  );
  assert.ok(
    shell.includes("apiDefinitions: consoleServices.apiDefinition") &&
      shell.includes("countAllApiDefinitions") &&
      shell.includes('case "api"'),
    "demo mode still reads the API definition fixture list, not a constant",
  );
  assert.ok(
    shell.includes("assets: consoleServices.asset") &&
      shell.includes("listAssetFolders") &&
      shell.includes("countAssets") &&
      shell.includes('case "assets"'),
    "demo mode still derives asset counts from folder counts, not a full loop",
  );
  assert.ok(
    shell.includes("NAV_COUNTS_CHANGED_EVENT"),
    "the shell must listen for targeted badge refreshes",
  );

  // Identity-level mutations notify the shell instead of requiring a reload.
  const notifySites: [string, string][] = [
    ["components/faqs/FaqManagementView.tsx", 'notifyNavCountsChanged("faq")'],
    [
      "components/documents/CreateDocumentModal.tsx",
      'notifyNavCountsChanged("documents")',
    ],
    [
      "components/editor/DuplicateDocumentModal.tsx",
      'notifyNavCountsChanged("documents")',
    ],
    [
      "components/snippets/SnippetManagementView.tsx",
      'notifyNavCountsChanged("snippets")',
    ],
    [
      "components/snippets/SnippetEditorView.tsx",
      'notifyNavCountsChanged("snippets")',
    ],
    [
      "components/assets/AssetManagementView.tsx",
      'notifyNavCountsChanged("assets")',
    ],
    [
      "components/api/ApiDefinitionManagementView.tsx",
      'notifyNavCountsChanged("api")',
    ],
    [
      "components/api/ApiDefinitionDetailView.tsx",
      'notifyNavCountsChanged("api")',
    ],
    [
      "components/sites/SiteManagementView.tsx",
      'notifyNavCountsChanged("sites")',
    ],
  ];
  for (const [relativePath, expected] of notifySites) {
    const source = fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
    assert.ok(
      source.includes(expected),
      `${relativePath} must refresh its sidebar badge after the mutation`,
    );
  }
});

test("Project identity chrome does not fabricate a version label", () => {
  const switcher = fs.readFileSync(
    path.join(repoRoot, "components/layout/ProjectSwitcherPopover.tsx"),
    "utf8",
  );
  assert.ok(
    !switcher.includes("project.version") &&
      !switcher.includes("sp.version") &&
      !switcher.includes("搜索项目名称、代号或版本"),
    "the switcher must not show a version badge or promise version search",
  );
  const sidebar = fs.readFileSync(
    path.join(repoRoot, "components/layout/ProjectSidebar.tsx"),
    "utf8",
  );
  assert.ok(
    !sidebar.includes("currentProject.version"),
    "the sidebar header keeps the project name and Organization only",
  );
});
