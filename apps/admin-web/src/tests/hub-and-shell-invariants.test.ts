import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_ORGS, FIXTURE_PROJECTS } from "../fixtures/mockData.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");

test("Hub & Shell Architectural Invariants from Decisions & State Acceptance Matrix", () => {
  // 1. 验证 ProjectSidebar 源码：绝对不含 OrgSwitcherPopover，只有 ProjectSwitcherPopover
  const projectSidebarSrc = fs.readFileSync(
    path.join(repoRoot, "components/layout/ProjectSidebar.tsx"),
    "utf8",
  );
  assert.ok(
    projectSidebarSrc.includes("ProjectSwitcherPopover"),
    "ProjectSidebar must include ProjectSwitcherPopover",
  );
  assert.ok(
    !projectSidebarSrc.includes("OrgSwitcherPopover"),
    "ProjectSidebar must strictly NOT include OrgSwitcherPopover (Decision A.1)",
  );

  // 2. 验证 OrgSidebar 源码：包含 OrgSwitcherPopover，且“组织空间”文案已修正为“组织管理”
  const orgSidebarSrc = fs.readFileSync(
    path.join(repoRoot, "components/layout/OrgSidebar.tsx"),
    "utf8",
  );
  assert.ok(
    orgSidebarSrc.includes("OrgSwitcherPopover"),
    "OrgSidebar must include OrgSwitcherPopover",
  );
  assert.ok(
    orgSidebarSrc.includes("组织管理"),
    "OrgSidebar section label must be corrected to '组织管理' (Decision 9)",
  );

  // 3. 验证 ProjectSwitcherPopover 源码：底部必须同时包含“新建项目”和“项目中心”两个入口
  const switcherPopoverSrc = fs.readFileSync(
    path.join(repoRoot, "components/layout/ProjectSwitcherPopover.tsx"),
    "utf8",
  );
  assert.ok(
    switcherPopoverSrc.includes("新建项目"),
    "ProjectSwitcherPopover must contain create project action (Decision 2)",
  );
  assert.ok(
    switcherPopoverSrc.includes("项目中心"),
    "ProjectSwitcherPopover must contain navigate to Hub action",
  );

  // 4. 验证 ProjectHub 源码：顶部一级 CTA 为“新建项目”，并包含 CreateProjectModal
  const projectHubSrc = fs.readFileSync(
    path.join(repoRoot, "components/hub/ProjectHub.tsx"),
    "utf8",
  );
  assert.ok(
    projectHubSrc.includes("CreateProjectModal"),
    "ProjectHub must include CreateProjectModal",
  );
  assert.ok(
    projectHubSrc.includes("新建项目"),
    "ProjectHub must have '新建项目' CTA",
  );

  // 5. 验证 CreateProjectModal：严格约束 template 仅为 blank，不形成永久类型
  const createModalSrc = fs.readFileSync(
    path.join(repoRoot, "components/hub/CreateProjectModal.tsx"),
    "utf8",
  );
  assert.ok(
    createModalSrc.includes('useState<"blank">("blank")') &&
      createModalSrc.includes('value="blank"'),
    "CreateProjectModal must default to blank template",
  );
  assert.ok(
    createModalSrc.includes("不形成永久项目类型实体"),
    "CreateProjectModal must state template invariant (ADR-009)",
  );

  // 6. 验证组织与项目隔离
  assert.equal(FIXTURE_ORGS.length, 3);
  const org1Projects = FIXTURE_PROJECTS.filter((p) => p.orgId === "org-1");
  assert.ok(
    org1Projects.length > 0,
    "org-1 should have visible projects assigned",
  );
});
