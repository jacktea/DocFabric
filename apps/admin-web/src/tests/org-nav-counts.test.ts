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

  const app = fs.readFileSync(path.join(repoRoot, "App.tsx"), "utf8");
  assert.ok(
    app.includes("orgFilteredHub.length"),
    "the project badge must come from the loaded Organization project list",
  );
  assert.ok(
    !app.includes("projects: orgFilteredHub.length"),
    "the project badge must not claim a count while the read is in flight or failed",
  );
  assert.ok(
    app.includes("memberDirectory.listMembers") &&
      app.includes("teamDirectory.listTeams"),
    "member and team badges must come from the Organization list endpoints",
  );
  assert.ok(
    app.includes("identityDirectory.getProvider"),
    "the OIDC marker must come from the identity provider read",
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
    shell.includes("new FixtureFaqService()") &&
      shell.includes("new DefaultDocumentService()") &&
      shell.includes("new FixtureTeamService()"),
    "demo mode must read its counts from the fixture services",
  );
  assert.ok(
    shell.includes("new HttpSiteService(") && shell.includes("next.sites ="),
    "the site badge must come from the site context read, not a fixture constant",
  );
  // P3-T037: the Space badge follows the Space list read, and a successful
  // create refreshes it without leaving the current route.
  assert.ok(
    shell.includes("new DefaultSpaceService()") &&
      shell.includes("new HttpSpaceService(") &&
      shell.includes("next.spaces =") &&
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
