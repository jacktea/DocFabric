import test from "node:test";
import assert from "node:assert/strict";
import {
  FIXTURE_ORGS,
  FIXTURE_PROJECTS,
  ORG_NAV_ITEMS,
  PROJECT_NAV_ITEMS,
} from "../fixtures/mockData.ts";

test("Organization vs Project Scope Isolation Invariants", () => {
  // 1. In Project Scope: Only Project Switcher allowed; Organization Switcher is strictly absent
  // Check that Project Navigation items do not contain Organization-level admin menus
  const projectNavIds = PROJECT_NAV_ITEMS.map((item) => item.id);
  assert.ok(
    !projectNavIds.includes("teams"),
    "Project nav should not contain 'teams'",
  );
  assert.ok(
    !projectNavIds.includes("integrations"),
    "Project nav should not contain 'integrations'",
  );
  assert.ok(
    projectNavIds.includes("overview"),
    "Project nav must contain 'overview'",
  );
  assert.ok(
    projectNavIds.includes("templates"),
    "Project nav must contain 'templates'",
  );
  assert.ok(
    !projectNavIds.includes("documents"),
    "Project nav must not contain retired 'documents'",
  );

  // 2. In Hub Scope: Org Navigation contains workspace menus
  const orgNavIds = ORG_NAV_ITEMS.map((item) => item.id);
  assert.ok(orgNavIds.includes("projects"), "Org nav must contain 'projects'");
  assert.ok(orgNavIds.includes("teams"), "Org nav must contain 'teams'");
  assert.ok(orgNavIds.includes("members"), "Org nav must contain 'members'");
  assert.ok(
    orgNavIds.includes("integrations"),
    "Org nav must contain 'integrations'",
  );
  assert.ok(orgNavIds.includes("settings"), "Org nav must contain 'settings'");

  // 3. Organization switching is scoped to Hub
  assert.equal(FIXTURE_ORGS.length, 3);
  const currentOrg = FIXTURE_ORGS.find((o) => o.isCurrent);
  assert.ok(currentOrg, "Must have an active current organization");
  assert.equal(currentOrg?.name, "智汇科技");

  // 4. Projects are scoped to their respective organization
  for (const proj of FIXTURE_PROJECTS) {
    assert.equal(
      proj.orgId,
      "org-1",
      `Project ${proj.name} should belong to org-1`,
    );
  }
});
