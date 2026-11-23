import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptCoreProject,
  DefaultProjectService,
} from "../services/projectService.ts";
import type {
  CoreProject,
  CoreCreateProjectRequest,
} from "../services/coreApiTypes.ts";

test("Core API adaptCoreProject domain model to UI view model mapping", () => {
  const core: CoreProject = {
    projectId: "proj-101",
    organizationId: "org-1",
    name: "AirPLM Enterprise",
    lifecycle: "active",
    defaultLocale: "zh-CN",
    defaultProductVersionId: "ver-1",
    authorization: {
      principalId: "user-1",
      organizationId: "org-1",
      projectId: "proj-101",
      spaceId: null,
      role: "administrator",
    },
  };

  const uiProject = adaptCoreProject(core);

  // 验证基础映射与派生
  assert.equal(uiProject.id, "proj-101");
  assert.equal(uiProject.orgId, "org-1");
  assert.equal(uiProject.name, "AirPLM Enterprise");
  assert.equal(uiProject.code, "AE"); // AirPLM Enterprise -> AE
  assert.equal(uiProject.status, "active");
  assert.ok(uiProject.description.includes("zh-CN"));
  // Project 契约只给 defaultProductVersionId，没有版本 key/名称。
  // 不得把「是否配置默认产品版本」伪造成 version 标签（曾挤占侧栏与卡片）。
  assert.equal(uiProject.version, "");

  // 验证单字代号派生
  const singleWordCore: CoreProject = {
    ...core,
    projectId: "proj-102",
    name: "GateFlow",
  };
  const singleUi = adaptCoreProject(singleWordCore);
  assert.equal(singleUi.code, "GA");

  // 验证已归档状态
  const archivedCore: CoreProject = {
    ...core,
    projectId: "proj-103",
    lifecycle: "archived",
  };
  const archivedUi = adaptCoreProject(archivedCore);
  assert.equal(archivedUi.status, "archived");
});

test("ProjectService: Template blank constraint and permanent type invariant", async () => {
  const service = new DefaultProjectService([]);

  // 1. 成功创建：template 为 blank
  const p1 = await service.createProject({
    organizationId: "org-1",
    name: "New Blank Knowledge",
    defaultLocale: "zh-CN",
    template: "blank",
  });
  assert.equal(p1.name, "New Blank Knowledge");
  assert.equal(p1.orgId, "org-1");
  assert.equal(p1.status, "active");

  // 2. 成功创建：省略 template（默认为 blank）
  const p2 = await service.createProject({
    organizationId: "org-1",
    name: "Another Project",
    defaultLocale: "en-US",
  });
  assert.equal(p2.name, "Another Project");

  // 3. 拒绝非法模板类型（ADR-009 与设计冻结不变量：不形成永久项目类型实体）
  await assert.rejects(
    async () => {
      await service.createProject({
        organizationId: "org-1",
        name: "Invalid Template Proj",
        defaultLocale: "zh-CN",
        template: "permanent_blog_type",
      } as unknown as CoreCreateProjectRequest);
    },
    /不支持的模板类型/,
    "Should reject non-blank templates",
  );

  // 4. 空名称校验
  await assert.rejects(
    async () => {
      await service.createProject({
        organizationId: "org-1",
        name: "   ",
        defaultLocale: "zh-CN",
      });
    },
    /项目名称不能为空/,
    "Should reject empty name",
  );

  // 5. 同组织重名拒绝 (409 Conflict)
  await assert.rejects(
    async () => {
      await service.createProject({
        organizationId: "org-1",
        name: "New Blank Knowledge",
        defaultLocale: "zh-CN",
      });
    },
    /该组织下已存在同名项目/,
    "Should reject duplicate name in same organization",
  );
});

test("ProjectService: Search, Filtering, and Sorting logic", async () => {
  const service = new DefaultProjectService();

  // 1. 列表获取全部
  const allRes = await service.listProjects("org-1");
  assert.ok(allRes.projects.length >= 2);

  // 2. 关键词模糊搜索
  const searchRes = await service.listProjects("org-1", {
    searchTerm: "gateflow",
  });
  assert.equal(searchRes.projects.length, 1);
  assert.equal(searchRes.projects[0].name, "GateFlow");

  // 3. 排序 (按名称)
  const sortRes = await service.listProjects("org-1", {
    sortBy: "name",
  });
  const names = sortRes.projects.map((p) => p.name);
  const sortedNames = [...names].sort((a, b) => a.localeCompare(b, "zh-CN"));
  assert.deepEqual(names, sortedNames);
});
