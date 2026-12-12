import { FixtureApiDefinitionService } from "../fixtures/services/apiDefinitionServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";

import {
  API_DEFINITION_DELETE_CONFIRMATION,
  apiDefinitionDeleteBlockedReason,
} from "../components/api/apiDefinitionList.ts";

const PROJECT_ID = "project-airplm";

function service(
  role: "administrator" | "editor" | "viewer" = "administrator",
) {
  return new FixtureApiDefinitionService({ role });
}

async function allDefinitions(svc: FixtureApiDefinitionService) {
  const result = await svc.listApiDefinitions(PROJECT_ID, {
    lifecycle: "all",
    limit: 100,
  });
  return result.items;
}

test("delete affordance explains why a definition cannot be removed", () => {
  assert.equal(
    apiDefinitionDeleteBlockedReason("administrator", "active", {
      revisionCount: 0,
      lifecycle: "active",
    }),
    null,
  );
  // ADR-060: definitions with revisions or archived lifecycle remain deletable into trash.
  assert.equal(
    apiDefinitionDeleteBlockedReason("administrator", "active", {
      revisionCount: 3,
      lifecycle: "active",
    }),
    null,
  );
  assert.equal(
    apiDefinitionDeleteBlockedReason("editor", "active", {
      revisionCount: 3,
      lifecycle: "archived",
    }),
    null,
  );
  assert.match(
    apiDefinitionDeleteBlockedReason("viewer", "active", {
      revisionCount: 0,
      lifecycle: "active",
    }) ?? "",
    /viewer/,
  );
  assert.match(
    apiDefinitionDeleteBlockedReason("administrator", "archived", {
      revisionCount: 0,
      lifecycle: "active",
    }) ?? "",
    /项目已归档/,
  );
});

test("delete confirmation states trash, slug release and non-published guarantee", () => {
  assert.match(API_DEFINITION_DELETE_CONFIRMATION, /回收站/);
  assert.match(API_DEFINITION_DELETE_CONFIRMATION, /slug/);
  assert.match(API_DEFINITION_DELETE_CONFIRMATION, /已激活/);
});

test("deleting an empty definition removes it from list, releases its slug and cleans replay records", async () => {
  const svc = service();
  const id = "api-airplm-billing-draft";
  await svc.deleteApiDefinition(id);

  const items = await allDefinitions(svc);
  assert.equal(
    items.some((item) => item.apiDefinitionId === id),
    false,
    "deleted definition must disappear from the refreshed list",
  );
  await assert.rejects(svc.getApiDefinition(id), /404|不可用/);
  // A retry observes the same post-state instead of resurrecting the row.
  await assert.rejects(svc.deleteApiDefinition(id), /404|不可用/);

  const recreated = await svc.createApiDefinition(
    PROJECT_ID,
    {
      slug: "airplm-billing-draft",
      name: "重建的计费 API",
      description: "删除后重新创建。",
    },
    "key-recreate",
  );
  assert.equal(recreated.value.slug, "airplm-billing-draft");
  assert.equal(recreated.value.revisionCount, 0);
});

test("definitions with revisions can be moved to trash under ADR-060", async () => {
  const svc = service();
  await svc.deleteApiDefinition("api-airplm-platform");
  const items = await allDefinitions(svc);
  assert.equal(
    items.some((item) => item.apiDefinitionId === "api-airplm-platform"),
    false,
  );

  await svc.deleteApiDefinition("api-airplm-deprecated");
  const afterArchived = await allDefinitions(svc);
  assert.equal(
    afterArchived.some(
      (item) => item.apiDefinitionId === "api-airplm-deprecated",
    ),
    false,
  );
});

test("a zero-revision definition can be archived and then deleted", async () => {
  const svc = service();
  const created = await svc.createApiDefinition(
    PROJECT_ID,
    {
      slug: "airplm-empty-archived",
      name: "待清理草稿",
      description: "测试归档后删除。",
    },
    "key-empty-archived",
  );
  const id = created.value.apiDefinitionId;
  await svc.archiveApiDefinition(id, "key-archive-empty");
  await svc.deleteApiDefinition(id);
  await assert.rejects(svc.getApiDefinition(id), /404|不可用/);
});

test("viewers cannot delete definitions", async () => {
  const viewer = service("viewer");
  await assert.rejects(
    viewer.deleteApiDefinition("api-airplm-billing-draft"),
    (error: Error & { status?: number }) => {
      assert.equal(error.status, 403);
      return true;
    },
  );
});
