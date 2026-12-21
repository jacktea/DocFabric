import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import {
  computeSpaceTreeWindow,
  SPACE_TREE_OVERSCAN,
  SPACE_TREE_ROW_HEIGHT,
  SPACE_TREE_VIRTUAL_THRESHOLD,
} from "../components/spaces/spaceTreeModel.ts";

const adminRoot = path.resolve(import.meta.dirname, "../..");
const srcRoot = path.join(adminRoot, "src");

function read(rel: string): string {
  return documentEditorSource(path.join(srcRoot, rel));
}

test("P8-T021: 1,000-node tree window mounts only the visible slice", () => {
  const window = computeSpaceTreeWindow(1_000, 34 * 500, 720);
  const rendered = window.end - window.start;
  assert.ok(
    rendered <=
      Math.ceil(720 / SPACE_TREE_ROW_HEIGHT) + SPACE_TREE_OVERSCAN * 2,
    `window must be viewport bounded, got ${rendered}`,
  );
  assert.ok(rendered < 60, "window must stay far below the 1,000 rows");
  assert.equal(window.paddingTop, window.start * SPACE_TREE_ROW_HEIGHT);
  assert.equal(
    window.paddingBottom,
    (1_000 - window.end) * SPACE_TREE_ROW_HEIGHT,
  );
  const small = computeSpaceTreeWindow(SPACE_TREE_VIRTUAL_THRESHOLD, 0, 720);
  assert.deepEqual(small, {
    start: 0,
    end: SPACE_TREE_VIRTUAL_THRESHOLD,
    paddingTop: 0,
    paddingBottom: 0,
  });
  const treePanel = read("components/spaces/SpaceTreePanel.tsx");
  assert.match(treePanel, /computeSpaceTreeWindow/);
  assert.match(treePanel, /visibleRows\.map\(/);
  assert.match(treePanel, /data-virtual-count=\{visibleRows\.length\}/);
  assert.match(treePanel, /data-total-rows=\{rows\.length\}/);
});

const DATATABLE_CALLERS = [
  "components/organizations/OrganizationMembersView.tsx",
  "components/snippets/SnippetManagementView.tsx",
  "components/identity/ApiTokensView.tsx",
  "components/spaces/SpaceFolderView.tsx",
  "components/spaces/SpaceTrashTab.tsx",
  "components/faqs/FaqManagementView.tsx",
  "components/sites/SiteSourcesTab.tsx",
  "components/sites/SiteRedirectsSection.tsx",
  "components/sites/SiteManagementView.tsx",
  "components/api/ApiDefinitionManagementView.tsx",
  "components/members/MembersPermissionsView.tsx",
  "components/spaces/SpaceDocumentTreeTable.tsx",
  "components/notifications/OrganizationNotificationsView.tsx",
  "components/audit/AuditLogsView.tsx",
  "components/ops/OutboxDlqView.tsx",
] as const;

test("P8-T021: every DataTable column set is useMemo-stable and rows are memoized", () => {
  const dataTable = read("components/patterns/DataTable.tsx");
  assert.match(dataTable, /function DataTableRowViewInner/);
  assert.match(dataTable, /const DataTableRowView = React\.memo\(/);
  assert.doesNotMatch(dataTable, /rows\.map\(\(row\) => \(\s*<TableRow/);
  const callSites = [...dataTable.matchAll(/<DataTable\b/g)].length;
  assert.equal(
    callSites,
    0,
    "DataTable.tsx itself is the component, not a caller",
  );
  let callers = 0;
  for (const rel of DATATABLE_CALLERS) {
    const source = read(rel);
    callers += [...source.matchAll(/<DataTable\b/g)].length;
    for (const match of source.matchAll(/columns=\{(.+?)\}/gs)) {
      const prop = match[1].trim();
      assert.match(
        source,
        new RegExp(`const ${prop}(?::[^=]*)? =\\s+useMemo`, "s"),
        `${rel}: ${prop} must be useMemo-stable for row memoization`,
      );
    }
  }
  assert.ok(
    callers >= 18,
    `all ${callers} business DataTable call sites are covered`,
  );
});

test("P8-T021: route/view/editor splitting and fixture isolation stay wired", () => {
  for (const [file, views] of [
    [
      "AppRoot.tsx",
      [
        "OrganizationSettings",
        "OrganizationSiteRuntimesView",
        "OrganizationNotificationsView",
        "AuditLogsView",
        "OutboxDlqView",
        "IdentityIntegration",
        "ApiTokensView",
        "TeamsHub",
        "OrganizationMembersView",
        "ProjectHub",
        "ProjectAppShell",
      ],
    ],
    [
      "components/shell/WorkspaceSlot.tsx",
      [
        "TemplateLibraryView",
        "SpaceListView",
        "SpaceWorkspaceView",
        "AssetManagementView",
        "DocumentDeepLinkResolver",
        "AuditLogsView",
      ],
    ],
  ] as const) {
    const source = read(file);
    for (const view of views) {
      assert.match(
        source,
        new RegExp(`import\\([^)]*${view}\\.tsx`),
        `${file} must lazy-load ${view}`,
      );
    }
  }
  const spaceView = read("components/spaces/SpaceWorkspaceView.tsx");
  assert.match(spaceView, /import\("\.\.\/editor\/DocumentEditor\.tsx"\)/);
  const deepLink = read("components/shell/DocumentDeepLinkResolver.tsx");
  assert.match(deepLink, /import\("\.\.\/editor\/DocumentEditor\.tsx"\)/);

  const vite = fs.readFileSync(path.join(adminRoot, "vite.config.ts"), "utf8");
  for (const group of [
    "editor-core",
    "editor-mermaid",
    "editor-katex",
    "vendor-react",
    "vendor-ui",
  ]) {
    assert.match(
      vite,
      new RegExp(`name: "${group}"`),
      `missing chunk ${group}`,
    );
  }

  const auth = read("auth/AuthProvider.tsx");
  assert.doesNotMatch(auth, /fixtures\/mockData/);
  assert.match(auth, /loadDemoServices/);
  const registry = read("services/demoServices.ts");
  assert.match(registry, /import\("\.\.\/fixtures\/demoServices\.ts"\)/);
});

// P8-T026: the real (non-demo) login path must never touch the lazily-loaded
// demo services. AppRoot used to initialize its organization fallbacks with an
// unconditional demoServices().data.organizations[0] read, which threw
// "demo services requested before loadDemoServices()" and blanked the console
// immediately after a live password login.
test("P8-T026: AppRoot real-mode organization fallbacks never load demo fixtures", () => {
  const appRoot = read("AppRoot.tsx");
  assert.match(appRoot, /const EMPTY_ORGANIZATION: Organization = \{/);
  assert.match(
    appRoot,
    /demo\s*\?\s*demoCurrentOrg\s*:\s*\(sessionOrg \?\? organizations\[0\] \?\? EMPTY_ORGANIZATION\)/,
  );
  assert.match(
    appRoot,
    /demo \? demoServices\(\)\.data\.organizations\[0\] : EMPTY_ORGANIZATION/,
  );
  assert.doesNotMatch(
    appRoot,
    /useState<Organization>\(\s*demoServices\(\)\.data\.organizations\[0\]/,
  );
  assert.doesNotMatch(
    appRoot,
    /sessionOrg \?\? organizations\[0\] \?\? demoServices\(\)/,
  );
});
