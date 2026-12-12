import { FixtureApiDefinitionService } from "../fixtures/services/apiDefinitionServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { type FixtureApiDefinitionOptions } from "../services/apiDefinitionService.ts";
import {
  MAX_API_DEFINITION_DOCUMENT_BYTES,
  apiDefinitionWritable,
  canImportRevision,
  filterDefinitions,
  loadedDefinitionCounts,
  revisionDiff,
  revisionSummaryMatchesDetail,
  utf8ByteSize,
} from "../components/api/apiDefinitionList.ts";

const PROJECT_ID = "project-airplm";

function service(options: FixtureApiDefinitionOptions = {}) {
  return new FixtureApiDefinitionService({
    role: "administrator",
    ...options,
  });
}

async function allDefinitions(svc: FixtureApiDefinitionService) {
  const result = await svc.listApiDefinitions(PROJECT_ID, {
    lifecycle: "all",
    limit: 100,
  });
  return result.items;
}

const VALID_DOC = `openapi: 3.1.0
info:
  title: Demo API
  version: 9.0.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      responses:
        '200':
          description: ok
tags:
  - name: pets
components:
  schemas:
    Pet:
      type: object
`;

const WARNING_DOC = `openapi: 3.0.3
info:
  title: Demo API
  version: 9.1.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      responses:
        '200':
          description: ok
tags:
  - name: pets
`;

const INVALID_NON_BLOCKING_DOC = `openapi: 3.0.3
info:
  title: Demo API
  version: 9.2.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: getPets
tags:
  - name: pets
`;

const BLOCKING_DOC = `swagger: "2.0"
info:
  title: Legacy API
  version: 1.0.0
paths: {}
`;

test("list 使用游标分页且不谎报总数", async () => {
  const svc = service();
  const first = await svc.listApiDefinitions(PROJECT_ID, {
    lifecycle: "all",
    limit: 2,
  });
  assert.equal(first.items.length, 2);
  assert.ok(first.nextCursor);
  const second = await svc.listApiDefinitions(PROJECT_ID, {
    lifecycle: "all",
    limit: 2,
    cursor: first.nextCursor ?? undefined,
  });
  const firstIds = new Set(first.items.map((item) => item.apiDefinitionId));
  assert.equal(
    second.items.filter((item) => firstIds.has(item.apiDefinitionId)).length,
    0,
  );
  assert.ok(second.items.length > 0);
  const all = await allDefinitions(svc);
  assert.equal(
    all.some((item) => item.latestRevision === null),
    true,
  );
});

test("每个 RevisionSummary 与精确 Revision 的验证状态和计数一致", async () => {
  const svc = service();
  const defs = await allDefinitions(svc);
  assert.ok(defs.length >= 5);
  for (const definition of defs) {
    const page = await svc.listApiDefinitionRevisions(
      definition.apiDefinitionId,
      {
        limit: 100,
      },
    );
    for (const summary of page.items) {
      const detail = await svc.getApiDefinitionRevision(
        definition.apiDefinitionId,
        summary.revision,
      );
      assert.equal(
        revisionSummaryMatchesDetail(summary, detail),
        true,
        `${definition.slug}#${summary.revision}`,
      );
    }
  }
});

test("列表筛选和已载入计数不使用假分母", async () => {
  const svc = service();
  const items = await allDefinitions(svc);
  const counts = loadedDefinitionCounts(items);
  assert.equal(counts.total, items.length);
  assert.equal(counts.active + counts.archived, counts.total);
  assert.equal(
    counts.valid + counts.warning + counts.invalid,
    counts.total - counts.withoutRevision,
  );

  const archived = filterDefinitions(items, {
    query: "",
    lifecycle: "archived",
    validation: "all",
  });
  assert.ok(archived.length >= 1);
  assert.equal(
    archived.every((item) => item.lifecycle === "archived"),
    true,
  );

  const invalid = filterDefinitions(items, {
    query: "",
    lifecycle: "all",
    validation: "invalid",
  });
  assert.equal(
    invalid.every((item) => item.latestRevision?.validationState === "invalid"),
    true,
  );

  const searched = filterDefinitions(items, {
    query: "bom",
    lifecycle: "all",
    validation: "all",
  });
  assert.ok(searched.some((item) => item.slug.includes("bom")));

  const empty = filterDefinitions(items, {
    query: "no-such-definition",
    lifecycle: "all",
    validation: "all",
  });
  assert.equal(empty.length, 0);
});

test("权限：viewer 只读，editor 可写；project/definition 归档冻结", () => {
  assert.equal(apiDefinitionWritable("viewer", "active"), false);
  assert.equal(apiDefinitionWritable("editor", "active"), true);
  assert.equal(apiDefinitionWritable("reviewer", "active"), true);
  assert.equal(apiDefinitionWritable("administrator", "active"), true);
  assert.equal(apiDefinitionWritable("administrator", "archived"), false);
  assert.equal(
    apiDefinitionWritable("administrator", "active", "archived"),
    false,
  );
});

test("预解析不写入修订；有效文档可导入且摘要与详情一致", async () => {
  const svc = service();
  const definition = await svc.getApiDefinition("api-airplm-platform");
  const before = definition.value.revisionCount;
  const preflight = await svc.preflightApiDefinitionRevision(
    definition.value.apiDefinitionId,
    VALID_DOC,
  );
  assert.equal(preflight.canImport, true);
  assert.equal(preflight.validation.state, "valid");
  assert.deepEqual(preflight.stats, { operations: 1, tags: 1, schemas: 1 });
  assert.equal(preflight.nextRevision, before + 1);

  const afterPreflight = await svc.getApiDefinition(
    definition.value.apiDefinitionId,
  );
  assert.equal(afterPreflight.value.revisionCount, before);

  const imported = await svc.importApiDefinitionRevision(
    definition.value.apiDefinitionId,
    VALID_DOC,
    "test-valid-1",
  );
  assert.equal(imported.revision, before + 1);
  assert.equal(imported.apiVersion, "9.0.0");

  const afterImport = await svc.getApiDefinition(
    definition.value.apiDefinitionId,
  );
  assert.equal(afterImport.value.revisionCount, before + 1);
  const summary = (
    await svc.listApiDefinitionRevisions(definition.value.apiDefinitionId, {
      limit: 1,
    })
  ).items[0];
  assert.equal(revisionSummaryMatchesDetail(summary, imported), true);
});

test("告警与非阻塞 invalid 文档可导入并保留为不可发布修订", async () => {
  const svc = service();
  const warning = await svc.preflightApiDefinitionRevision(
    "api-airplm-legacy",
    WARNING_DOC,
  );
  assert.equal(warning.validation.state, "warning");
  assert.equal(warning.canImport, true);

  const invalid = await svc.preflightApiDefinitionRevision(
    "api-airplm-legacy",
    INVALID_NON_BLOCKING_DOC,
  );
  assert.equal(invalid.validation.state, "invalid");
  assert.equal(invalid.blocking, 0);
  assert.equal(invalid.canImport, true);
  assert.ok(invalid.validation.errorCount > 0);

  const imported = await svc.importApiDefinitionRevision(
    "api-airplm-legacy",
    INVALID_NON_BLOCKING_DOC,
    "test-invalid-1",
  );
  assert.equal(imported.validation.state, "invalid");
});

test("阻塞错误阻止导入且不增加修订", async () => {
  const svc = service();
  const definition = await svc.getApiDefinition("api-airplm-platform");
  const before = definition.value.revisionCount;
  const preflight = await svc.preflightApiDefinitionRevision(
    definition.value.apiDefinitionId,
    BLOCKING_DOC,
  );
  assert.equal(preflight.canImport, false);
  assert.ok(preflight.blocking > 0);
  await assert.rejects(
    svc.importApiDefinitionRevision(
      definition.value.apiDefinitionId,
      BLOCKING_DOC,
      "test-blocking-1",
    ),
    (err: { status?: number }) => err.status === 422,
  );
  const after = await svc.getApiDefinition(definition.value.apiDefinitionId);
  assert.equal(after.value.revisionCount, before);
});

test("导入使用幂等键；归档终态与 ETag 冲突可见", async () => {
  const svc = service();
  const definition = await svc.getApiDefinition("api-airplm-platform");
  const first = await svc.importApiDefinitionRevision(
    definition.value.apiDefinitionId,
    VALID_DOC,
    "test-replay-1",
  );
  const replay = await svc.importApiDefinitionRevision(
    definition.value.apiDefinitionId,
    VALID_DOC,
    "test-replay-1",
  );
  assert.equal(replay.revision, first.revision);
  const afterReplay = await svc.getApiDefinition(
    definition.value.apiDefinitionId,
  );
  assert.equal(
    afterReplay.value.revisionCount,
    definition.value.revisionCount + 1,
  );

  const stale = await svc
    .updateApiDefinition(
      definition.value.apiDefinitionId,
      { name: "过期名称" },
      definition.etag,
    )
    .catch((err: { status?: number }) => err);
  assert.equal((stale as { status?: number }).status, 412);

  const archived = await svc.archiveApiDefinition(
    definition.value.apiDefinitionId,
    "test-archive-1",
  );
  assert.equal(archived.value.lifecycle, "archived");
  await assert.rejects(
    svc.updateApiDefinition(
      definition.value.apiDefinitionId,
      { name: "归档后更新" },
      archived.etag,
    ),
    (err: { status?: number }) => err.status === 409,
  );
  await assert.rejects(
    svc.importApiDefinitionRevision(
      definition.value.apiDefinitionId,
      VALID_DOC,
      "test-archive-import-1",
    ),
    (err: { status?: number }) => err.status === 409,
  );
});

test("viewer 写操作返回 403；auth/forbidden/empty 场景可复现", async () => {
  const viewer = service({ role: "viewer" });
  await assert.rejects(
    viewer.createApiDefinition(
      PROJECT_ID,
      { slug: "viewer-create", name: "Viewer Create", description: "" },
      "test-viewer-1",
    ),
    (err: { status?: number }) => err.status === 403,
  );
  const readable = await viewer.listApiDefinitions(PROJECT_ID, {
    lifecycle: "all",
    limit: 100,
  });
  assert.ok(readable.items.length > 0);
  assert.equal(readable.items[0].authorization.role, "viewer");

  await assert.rejects(
    service({ scenario: "auth" }).listApiDefinitions(PROJECT_ID, {
      lifecycle: "all",
    }),
    (err: { status?: number }) => err.status === 401,
  );
  await assert.rejects(
    service({ scenario: "forbidden" }).getApiDefinition("api-airplm-platform"),
    (err: { status?: number }) => err.status === 403,
  );
  const empty = await service({ scenario: "empty" }).listApiDefinitions(
    PROJECT_ID,
    {
      lifecycle: "all",
    },
  );
  assert.deepEqual(empty.items, []);

  const conflict = service({ scenario: "conflict" });
  const target = await conflict.getApiDefinition("api-airplm-platform");
  await assert.rejects(
    conflict.updateApiDefinition(
      "api-airplm-platform",
      { name: "冲突更新" },
      target.etag,
    ),
    (err: { status?: number; code?: string }) =>
      err.status === 412 && err.code === "RESOURCE_CONFLICT",
  );
});

test("修订差异只用存储摘要，且与详情计数一致", async () => {
  const svc = service();
  const page = await svc.listApiDefinitionRevisions("api-airplm-platform", {
    limit: 100,
  });
  const target = page.items[0];
  const base = page.items[1];
  const targetDetail = await svc.getApiDefinitionRevision(
    "api-airplm-platform",
    target.revision,
  );
  assert.equal(revisionSummaryMatchesDetail(target, targetDetail), true);
  const diff = revisionDiff(base, target);
  assert.ok(diff);
  assert.equal(
    diff.stats.operations,
    target.stats.operations - base.stats.operations,
  );
  assert.equal(diff.stats.tags, target.stats.tags - base.stats.tags);
  assert.equal(diff.stats.schemas, target.stats.schemas - base.stats.schemas);
  assert.equal(diff.byteSizeDelta, target.byteSize - base.byteSize);
  assert.equal(diff.validationState.to, target.validationState);
});

test("导入按钮只在文档未变化、未超限且可导入时启用", async () => {
  const svc = service();
  const preflight = await svc.preflightApiDefinitionRevision(
    "api-airplm-platform",
    VALID_DOC,
  );
  assert.equal(canImportRevision(preflight, VALID_DOC, VALID_DOC), true);
  assert.equal(
    canImportRevision(preflight, `${VALID_DOC}\n# changed`, VALID_DOC),
    false,
  );
  assert.equal(canImportRevision(null, VALID_DOC, VALID_DOC), false);
  assert.equal(
    canImportRevision(
      preflight,
      "x".repeat(MAX_API_DEFINITION_DOCUMENT_BYTES + 1),
      "x".repeat(MAX_API_DEFINITION_DOCUMENT_BYTES + 1),
    ),
    false,
  );
  assert.equal(utf8ByteSize("中文"), 6);
});
