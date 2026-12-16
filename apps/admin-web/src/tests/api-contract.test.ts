import { FixtureApiDefinitionService } from "../fixtures/services/apiDefinitionServiceFixture.ts";
import {
  fidelityShowcaseContract,
  fixtureApiContract,
} from "../services/apiContractFixture.ts";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCurlCommand,
  buildSampleCandidates,
  buildSampleJsonText,
  buildSampleValueForSchema,
  buildSchemaFieldTree,
  buildTryItUrl,
  buildTypeRefFieldTree,
  constraintLabels,
  effectiveSecurity,
  filterOperations,
  filterSchemas,
  formatTypeSignature,
  isNonObjectSchema,
  operationGroups,
  operationTag,
  parameterEnumValues,
  parameterExampleText,
  preferredMediaIndex,
  referencingOperations,
  requirementLabel,
  resolveMediaTypes,
  schemaReferences,
  schemaSummaryMeta,
  securityLabel,
  typeLabel,
} from "../components/api/apiContract.ts";
import {
  isSafeMarkdownUrl,
  markdownPlainText,
  parseSafeMarkdown,
} from "../components/api/safeMarkdown.ts";
import {
  buildSampleValueForSchema as buildSharedSampleValueForSchema,
  buildSchemaFieldTree as buildSharedSchemaFieldTree,
  formatConstraintLabels as formatSharedConstraintLabels,
  parseSafeMarkdown as parseSharedSafeMarkdown,
  typeLabel as sharedTypeLabel,
  type ApiDefinitionContract as SharedApiDefinitionContract,
} from "@docfabric/api-contract-model";
import type { ApiDefinitionContract as CoreClientApiDefinitionContract } from "../services/apiContractTypes.ts";

async function richContract() {
  const service = new FixtureApiDefinitionService();
  return service.getApiDefinitionContract("api-airplm-contract", 2);
}

test("P6-T004: operations filter by tag/search and group untagged last", async () => {
  const contract = await richContract();
  assert.equal(contract.operations.length, 3);

  const all = filterOperations(contract, "", "");
  assert.equal(all.length, 3);

  const admin = filterOperations(contract, "", "admin");
  assert.deepEqual(
    admin.map((operation) => operation.operationId),
    ["createPet"],
  );

  const searched = filterOperations(contract, "宠物", "");
  assert.deepEqual(searched.map((operation) => operation.operationId).sort(), [
    "createPet",
    "listPets",
  ]);

  const unmatched = filterOperations(contract, "不存在", "");
  assert.equal(unmatched.length, 0);

  const groups = operationGroups(all);
  assert.equal(groups.at(-1)?.tag, "未分类");
  assert.equal(operationTag(all[0]), "pets");
});

test("P6-T004: security OR/AND/explicit-empty/inherited/anonymous semantics", async () => {
  const contract = await richContract();
  const listPets = contract.operations.find(
    (operation) => operation.operationId === "listPets",
  );
  const createPet = contract.operations.find(
    (operation) => operation.operationId === "createPet",
  );
  assert(listPets && createPet);

  // Root requirements are sibling OR groups; schemes inside one requirement are AND.
  assert.deepEqual(contract.security, [
    { bearerAuth: [] },
    { oauth2: ["read"] },
  ]);
  assert.equal(
    requirementLabel({ bearerAuth: [], oauth2: ["read"] }),
    "bearerAuth 且 oauth2（read）",
  );
  assert.equal(requirementLabel({}), "匿名（空 requirement）");

  const inherited = effectiveSecurity(listPets, contract.security);
  assert.equal(inherited.source, "root");
  assert.equal(inherited.requirements.length, 2);
  assert.match(securityLabel(listPets, contract.security), /^继承根级：/);

  const explicitEmpty = effectiveSecurity(createPet, contract.security);
  assert.equal(explicitEmpty.source, "operation");
  assert.deepEqual(explicitEmpty.requirements, []);
  assert.equal(
    securityLabel(createPet, contract.security),
    "显式关闭（security: []）",
  );

  const anonymousOperation = { ...listPets, security: null };
  assert.equal(securityLabel(anonymousOperation, []), "未声明（匿名）");
});

test("P6-T004: 3.1 null is nullable and arrays expose item refs", async () => {
  const contract = await richContract();
  const listPets = contract.operations.find(
    (operation) => operation.operationId === "listPets",
  );
  assert(listPets);
  const parameter = listPets.parameters[0];
  assert.equal(parameter.schema.type, "integer");
  assert.equal(parameter.schema.nullable, true);
  assert.equal(typeLabel(parameter.schema), "integer");
  assert.equal(typeLabel(listPets.responses[0].schema), "array<Pet>");

  const pet = contract.schemas.find((schema) => schema.name === "Pet");
  assert(pet);
  const name = pet.properties.find((property) => property.name === "name");
  assert(name);
  assert.equal(name.type, "string");
  assert.equal(name.nullable, true);
});

test("P6-T004: model references and cycles fold without infinite expansion", async () => {
  const contract = await richContract();
  const pet = contract.schemas.find((schema) => schema.name === "Pet");
  const owner = contract.schemas.find((schema) => schema.name === "Owner");
  assert(pet && owner);
  assert.equal(pet.cycle, true);
  assert.equal(owner.cycle, true);

  const ownerProperty = pet.properties.find(
    (property) => property.name === "owner",
  );
  assert(ownerProperty);
  assert.equal(ownerProperty.ref, "Owner");
  assert.equal(ownerProperty.cycle, true);

  assert.deepEqual(schemaReferences(contract, "Pet"), {
    inbound: ["Owner"],
    outbound: ["Owner"],
  });
  assert.deepEqual(schemaReferences(contract, "Owner"), {
    inbound: ["Pet"],
    outbound: ["Pet"],
  });

  const entity = filterSchemas(contract, "", "entity");
  assert.deepEqual(
    entity.map((schema) => schema.name),
    ["Pet"],
  );
});

test("P6-T004: invalid retained revision exposes unresolved references read-only", async () => {
  const service = new FixtureApiDefinitionService();
  const invalid = await service.getApiDefinitionContract(
    "api-airplm-contract",
    1,
  );
  assert.equal(invalid.revision, 1);
  assert.equal(invalid.unresolvedReferences.length, 1);
  assert.equal(
    invalid.unresolvedReferences[0].ref,
    "#/components/schemas/Missing",
  );
  assert.equal(invalid.operations.length, 1);
  assert.equal(invalid.schemas.length, 1);

  await assert.rejects(
    service.getApiDefinitionContract("api-airplm-contract", 99),
    /NOT_FOUND|404/,
  );
});

test("ADR-075: schema field tree expands nested refs without infinite cycles and builds sample JSON", async () => {
  const contract = await richContract();
  const petTree = buildSchemaFieldTree(contract, "Pet");
  assert(petTree.length > 0);
  const ownerField = petTree.find((node) => node.name === "owner");
  assert(ownerField);
  assert.equal(ownerField.ref, "Owner");
  assert.equal(ownerField.cycleFolded, true);

  const createOp = contract.operations.find(
    (op) => op.operationId === "createPet",
  );
  assert(createOp?.requestBody);
  const sampleJson = buildSampleJsonText(contract, createOp.requestBody.schema);
  assert(sampleJson && sampleJson.startsWith("{"));
  const parsed = JSON.parse(sampleJson) as Record<string, unknown>;
  assert.equal(typeof parsed, "object");
});

test("ADR-075: buildTryItUrl, buildCurlCommand, and Fixture Try-It execution", async () => {
  const url = buildTryItUrl(
    "https://api.example.com/v1/",
    "/pets/{petId}/owners",
    { petId: "pet 1" },
    { limit: "20", empty: "" },
  );
  assert.equal(url, "https://api.example.com/v1/pets/pet%201/owners?limit=20");

  const curl = buildCurlCommand(
    "POST",
    url,
    [{ name: "Authorization", value: "Bearer secret" }],
    '{"name":"Milo"}',
  );
  assert.match(curl, /curl -X POST/);
  assert.match(curl, /Authorization: Bearer secret/);

  const service = new FixtureApiDefinitionService();
  const okRes = await service.executeApiDefinitionTryIt(
    "api-airplm-contract",
    2,
    {
      method: "POST",
      url: "https://api.airplm.example.com/v1/pets",
      headers: [{ name: "Content-Type", value: "application/json" }],
      body: '{"name":"Milo"}',
    },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 201);

  const ssrfRes = await service.executeApiDefinitionTryIt(
    "api-airplm-contract",
    2,
    {
      method: "GET",
      url: "http://127.0.0.1:8080/internal",
    },
  );
  assert.equal(ssrfRes.ok, false);
  assert.equal(ssrfRes.diagnosticCode, "SSRF_BLOCKED");
});

test("Step 2: non-object schemas (enum, alias, array, dictionary, union) expose full signatures and samples", () => {
  const contract = fixtureApiContract({
    apiDefinitionId: "api-fidelity-contract",
    revision: 1,
    apiVersion: "3.0.0",
    openapiVersion: "3.1.0",
    document: "",
  });

  const statusSchema = contract.schemas.find((s) => s.name === "AiJobStatus");
  const idSchema = contract.schemas.find((s) => s.name === "Id");
  const listSchema = contract.schemas.find((s) => s.name === "AiJobList");
  const dictSchema = contract.schemas.find((s) => s.name === "TagLabels");
  const unionSchema = contract.schemas.find((s) => s.name === "ActionPayload");
  assert(statusSchema && idSchema && listSchema && dictSchema && unionSchema);

  assert.equal(isNonObjectSchema(statusSchema), true);
  assert.match(schemaSummaryMeta(statusSchema), /4 个枚举值/);
  assert.equal(buildSampleValueForSchema(contract, "AiJobStatus"), "queued");

  assert.equal(isNonObjectSchema(idSchema), true);
  assert.equal(formatTypeSignature(idSchema), "string<uuid>");
  assert.match(schemaSummaryMeta(idSchema), /类型别名/);
  assert.deepEqual(constraintLabels(idSchema.constraints), [
    "最短 36",
    "最长 36",
    "模式 ^[0-9a-f-]+$",
  ]);
  assert.equal(
    buildSampleValueForSchema(contract, "Id"),
    "01950000-0000-7000-8000-000000000001",
  );

  assert.equal(isNonObjectSchema(listSchema), true);
  assert.equal(typeLabel(listSchema), "array<AiJob>");
  assert.match(schemaSummaryMeta(listSchema), /数组模型/);
  assert.deepEqual(constraintLabels(listSchema.constraints), [
    "最少元素 0",
    "最多元素 100",
    "元素唯一",
  ]);
  const listSample = buildSampleValueForSchema(contract, "AiJobList");
  assert(Array.isArray(listSample) && listSample.length === 1);

  assert.equal(isNonObjectSchema(dictSchema), true);
  assert.equal(typeLabel(dictSchema), "map<string, string>");
  assert.match(schemaSummaryMeta(dictSchema), /字典模型/);
  assert.deepEqual(buildSampleValueForSchema(contract, "TagLabels"), {
    key: "string",
  });

  assert.equal(isNonObjectSchema(unionSchema), true);
  assert.match(schemaSummaryMeta(unionSchema), /oneOf · 2 个分支/);
});

test("Step 2: schema tree expands array items, inline objects, variants, writeOnly and all 13 constraints", () => {
  const tree = buildSchemaFieldTree(fidelityShowcaseContract, "AiJob");
  const itemsNode = tree.find((n) => n.name === "items");
  assert(itemsNode);
  assert.equal(itemsNode.itemRef, "AiJobItem");
  assert.equal(itemsNode.children.length, 1);
  assert.equal(itemsNode.children[0].name, "name");
  assert.deepEqual(itemsNode.constraints, [
    "最少元素 1",
    "最多元素 20",
    "元素唯一",
  ]);

  const metaNode = tree.find((n) => n.name === "metadata");
  assert(metaNode);
  assert.equal(metaNode.children.length, 1);
  assert.equal(metaNode.children[0].name, "traceId");

  const secretNode = tree.find((n) => n.name === "secretToken");
  assert(secretNode);
  assert.equal(secretNode.writeOnly, true);

  const progressNode = tree.find((n) => n.name === "progress");
  assert(progressNode);
  assert.deepEqual(progressNode.constraints, ["> 0", "< 100", "倍数 0.5"]);

  const constNode = tree.find((n) => n.name === "constVersion");
  assert(constNode);
  assert.deepEqual(constNode.constraints, ["常量 v3"]);

  const targetNode = tree.find((n) => n.name === "target");
  assert(targetNode);
  assert.equal(targetNode.variantKind, "anyOf");
  assert.equal(targetNode.variants.length, 2);
  assert.deepEqual(targetNode.variants[0].enumValues, ["all"]);
  assert.equal(targetNode.variants[1].children.length, 1);
  assert.equal(targetNode.variants[1].children[0].name, "spaceId");

  // Cross-references include array items, variants, and multi-media schemas
  const aiJobRefs = schemaReferences(fidelityShowcaseContract, "AiJob");
  assert(aiJobRefs.outbound.includes("AiJobItem"));
  assert(aiJobRefs.outbound.includes("AiJobStatus"));
  assert(aiJobRefs.outbound.includes("Id"));
  assert(aiJobRefs.inbound.includes("AiJobList"));
  assert(aiJobRefs.inbound.includes("ActionPayload"));

  const idOps = referencingOperations(fidelityShowcaseContract, "Id");
  assert.deepEqual(
    idOps.map((op) => op.operationId),
    ["createAiJob"],
  );
});

test("Step 2: native example/examples priority, multi Content-Type, inline TypeRef tree and enum parameter helpers", () => {
  const listOp = fidelityShowcaseContract.operations.find(
    (op) => op.operationId === "listAiJobs",
  );
  const createOp = fidelityShowcaseContract.operations.find(
    (op) => op.operationId === "createAiJob",
  );
  assert(listOp && createOp && createOp.requestBody);

  // Parameter enum extraction (both $ref enum and inline enum) & native example
  const statusParam = listOp.parameters[0];
  const kindParam = listOp.parameters[1];
  assert.deepEqual(parameterEnumValues(fidelityShowcaseContract, statusParam), [
    "queued",
    "running",
    "succeeded",
    "failed",
  ]);
  assert.equal(parameterExampleText(statusParam), "running");
  assert.deepEqual(parameterEnumValues(fidelityShowcaseContract, kindParam), [
    "guide",
    "faq",
  ]);

  // Multi Content-Type resolution + named examples
  const res200 = listOp.responses[0];
  const resMedia = resolveMediaTypes(res200);
  assert.equal(resMedia.length, 2);
  assert.equal(preferredMediaIndex(resMedia), 0);
  const candidates200 = buildSampleCandidates(
    fidelityShowcaseContract,
    resMedia[0].schema,
    {
      mediaExample: resMedia[0].example,
      mediaExamples: resMedia[0].examples,
      fallbackExample: res200.example,
    },
  );
  assert.equal(candidates200.length, 2);
  assert.equal(candidates200[0].isNative, true);
  assert.match(candidates200[0].label, /runningList/);

  const problemMedia = resMedia[1];
  const inlineFields = buildTypeRefFieldTree(
    fidelityShowcaseContract,
    problemMedia.schema,
  );
  assert.equal(inlineFields.length, 1);
  assert.equal(inlineFields[0].name, "code");

  // Request body multi Content-Type native example
  const reqMedia = resolveMediaTypes(createOp.requestBody);
  assert.equal(reqMedia.length, 2);
  const formCandidates = buildSampleCandidates(
    fidelityShowcaseContract,
    reqMedia[1].schema,
    {
      mediaExample: reqMedia[1].example,
      mediaExamples: reqMedia[1].examples,
    },
  );
  assert.equal(formCandidates[0].isNative, true);
  assert.match(formCandidates[0].jsonText, /target_space_id/);

  // Backward compatibility: legacy contract without optional Step 1 fields
  const legacyCandidate = buildSampleCandidates(
    {
      ...fidelityShowcaseContract,
      schemas: [
        {
          name: "LegacyThing",
          type: "object",
          format: null,
          nullable: false,
          description: null,
          deprecated: false,
          required: [],
          properties: [],
          allOf: [],
          oneOf: [],
          anyOf: [],
          cycle: false,
        },
      ],
    },
    {
      type: "object",
      format: null,
      nullable: false,
      ref: "LegacyThing",
      items: null,
    },
  );
  assert.equal(legacyCandidate[0].isNative, false);
  assert.equal(legacyCandidate[0].jsonText, "{}");
});

test("Step 2: safeMarkdown parses common syntax while neutralizing XSS and unsafe URLs", () => {
  assert.equal(isSafeMarkdownUrl("https://docs.example.com/a"), true);
  assert.equal(isSafeMarkdownUrl("/docs/guide"), true);
  assert.equal(isSafeMarkdownUrl("#section"), true);
  assert.equal(isSafeMarkdownUrl("javascript:alert(1)"), false);
  assert.equal(isSafeMarkdownUrl("data:text/html,<script>1</script>"), false);
  assert.equal(isSafeMarkdownUrl("//evil.example.com"), false);

  const blocks = parseSafeMarkdown(
    [
      "## 概览",
      "",
      "支持 **粗体**、*斜体*、`target_space_id` 保留下划线，以及 [安全链接](https://example.com) 和 [危险](javascript:alert(1))。",
      "",
      "- 第一项 <script>alert(1)</script>",
      "- 第二项",
      "",
      "```json",
      '{"ok": true}',
      "```",
    ].join("\n"),
  );

  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[1].kind, "paragraph");
  if (blocks[1].kind === "paragraph") {
    const inlines = blocks[1].lines[0];
    assert(
      inlines.some((n) => n.kind === "code" && n.text === "target_space_id"),
    );
    assert(
      inlines.some(
        (n) => n.kind === "link" && n.href === "https://example.com",
      ),
    );
    assert(
      !inlines.some(
        (n) => n.kind === "link" && n.href.startsWith("javascript:"),
      ),
    );
  }
  assert.equal(blocks[2].kind, "ul");
  assert.equal(blocks[3].kind, "code");
  assert.match(markdownPlainText("**状态**：`running`"), /状态：running/);
});

test("Step 2: admin-web API viewer components uphold Step 2 UX & layout guardrails", () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const apiDir = path.resolve(__dirname, "../components/api");
  const schemaView = readFileSync(
    path.join(apiDir, "SchemaStructureView.tsx"),
    "utf8",
  );
  const opsTab = readFileSync(
    path.join(apiDir, "ApiContractOperationsTab.tsx"),
    "utf8",
  );
  const schemasTab = readFileSync(
    path.join(apiDir, "ApiContractSchemasTab.tsx"),
    "utf8",
  );
  const tryItPanel = readFileSync(
    path.join(apiDir, "ApiTryItPanel.tsx"),
    "utf8",
  );

  // Misleading empty-properties prompt removed
  assert.doesNotMatch(schemasTab, /该模型未声明属性/);
  assert.doesNotMatch(schemaView, /未声明对象属性/);

  // Side-by-side @container split layout + MarkdownText + multi Content-Type + Headers + TryIt enum SelectControl
  assert.match(schemaView, /@container/);
  assert.match(schemaView, /并排对照/);
  assert.match(schemaView, /NonObjectSummaryBlock/);
  assert.match(schemaView, /FIELD_TREE_GRID_COLS/);
  assert.match(schemaView, /说明与约束/);
  assert.doesNotMatch(schemaView, /min-w-\[190px\]/);
  assert.match(schemasTab, /schemaSummaryMeta/);
  assert.match(schemasTab, /NonObjectSummaryBlock/);
  assert.match(opsTab, /ResponseHeadersBlock/);
  assert.match(opsTab, /请求体 Content-Type 切换/);
  assert.match(opsTab, /aria-expanded=\{!isCollapsed\}/);
  assert.match(opsTab, /MarkdownText/);
  assert.match(tryItPanel, /TryItParamInput/);
  assert.match(tryItPanel, /parameterEnumValues/);
  assert.match(tryItPanel, /重置为原生示例/);
});

test("@docfabric/core-client ApiDefinitionContract stays structurally assignable to @docfabric/api-contract-model and runtime outputs align", () => {
  // Compile-time structural assignability guarantee (Candidate #7)
  const coreContract: CoreClientApiDefinitionContract =
    fidelityShowcaseContract;
  const sharedContract: SharedApiDefinitionContract = coreContract;
  assert.equal(sharedContract.apiVersion, coreContract.apiVersion);

  const idSchema = coreContract.schemas.find((s) => s.name === "Id");
  assert(idSchema);
  assert.equal(
    typeLabel(idSchema),
    sharedTypeLabel(sharedContract.schemas.find((s) => s.name === "Id")!),
  );
  assert.deepEqual(
    constraintLabels(idSchema.constraints),
    formatSharedConstraintLabels(idSchema.constraints),
  );
  assert.deepEqual(
    buildSchemaFieldTree(coreContract, "AiJob"),
    buildSharedSchemaFieldTree(sharedContract, "AiJob"),
  );
  assert.deepEqual(
    buildSampleValueForSchema(coreContract, "AiJobList"),
    buildSharedSampleValueForSchema(sharedContract, "AiJobList"),
  );
  assert.deepEqual(
    parseSafeMarkdown("## 标题\n\n支持 `user_id` 与 [文档](/docs)"),
    parseSharedSafeMarkdown("## 标题\n\n支持 `user_id` 与 [文档](/docs)"),
  );
});
