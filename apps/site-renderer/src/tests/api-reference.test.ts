// P6-T006 unit tests: every reader derivation must come from one frozen
// api-payload; identity/digest mismatches are hard failures, and examples are
// deterministic contract-derived documentation rather than runnable clients.
import assert from "node:assert/strict";
import test from "node:test";
import { loadApiPayload, loadPublicationFixture } from "../lib/loader.ts";
import {
  apiAlternative,
  apiEntriesForLocale,
  apiIndexRoute,
  codeSamples,
  constraintLabels,
  effectiveSecurity,
  filterOperations,
  nestedPropertyRows,
  operationGroups,
  primaryResponse,
  requestBodySchema,
  requestExample,
  requirementLabel,
  responseExample,
  responseHasBody,
  schemaAnchor,
  schemaReferences,
  schemaUsage,
  securityLabel,
  typeLabel,
  validationStateLabel,
} from "../lib/api.ts";
import type {
  ApiContractOperation,
  ApiDefinitionContract,
  PublicationManifest,
} from "../types.ts";

const manifest = loadPublicationFixture("normal");
const api = manifest.apis[0];
const payload = loadApiPayload(
  {
    mode: "fixture",
    manifest,
    effectiveTheme: null,
    publicationId: "x",
    buildId: null,
    assetPrefix: "/",
  },
  api,
);
const contract = payload.contract;

test("fixed payload identity, digest and media type are hard requirements", () => {
  const source = {
    mode: "fixture" as const,
    manifest,
    effectiveTheme: null,
    publicationId: "x",
    buildId: null,
    assetPrefix: "/",
  };
  assert.equal(payload.schema, "api-payload");
  assert.equal(payload.definitionRevision, api.definitionRevision);
  assert.equal(payload.documentSha256.length, 64);

  assert.throws(
    () =>
      loadApiPayload(source, {
        ...api,
        definitionRevision: api.definitionRevision + 1,
      }),
    /identity mismatch/,
  );
  assert.throws(
    () =>
      loadApiPayload(source, {
        ...api,
        payload: { ...api.payload, sha256: "0".repeat(64) },
      }),
    /digest mismatch/,
  );
  assert.throws(
    () =>
      loadApiPayload(source, {
        ...api,
        payload: { ...api.payload, mediaType: "text/plain" },
      }),
    /media type/,
  );
});

test("API catalog route derives only from the reserved .../api convention", () => {
  const synthetic = {
    ...manifest,
    apis: [
      { ...api, route: "/v1/en/api/users-api" },
      { ...api, route: "/v1/en/api/orders-api", apiDefinitionId: "orders" },
    ],
  } as unknown as PublicationManifest;
  assert.equal(apiIndexRoute(synthetic, "en"), "/v1/en/api");
  assert.equal(
    apiIndexRoute(manifest, "en"),
    null,
    "legacy demo route has no catalog",
  );
  assert.equal(apiIndexRoute({ ...manifest, apis: [] }, "en"), null);

  const mixed = {
    ...manifest,
    apis: [
      { ...api, route: "/v1/en/api/users-api" },
      { ...api, route: "/en/v1/legacy", apiDefinitionId: "legacy" },
    ],
  } as unknown as PublicationManifest;
  assert.equal(apiIndexRoute(mixed, "en"), null);
});

test("locale switching keeps the same Definition identity", () => {
  const zh = {
    ...api,
    locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
    route: "/zh-CN/v1/api-users",
  };
  const withZh = { ...manifest, apis: [api, zh] } as PublicationManifest;
  assert.equal(
    apiAlternative(withZh, api, "zh-CN")?.apiDefinitionId,
    api.apiDefinitionId,
  );
  assert.equal(apiAlternative(withZh, api, "fr"), null);
  assert.equal(apiEntriesForLocale(withZh, "zh-CN").length, 1);
});

test("operation grouping, tag filtering and search use contract counts", () => {
  const groups = operationGroups(contract, contract.operations);
  assert.deepEqual(
    groups.map((group) => [group.tag, group.operations.length]),
    [
      ["用户管理", 5],
      ["访问权限", 1],
    ],
  );
  assert.equal(contract.tags[0].operationCount, 5);
  assert.equal(filterOperations(contract.operations, "", "用户管理").length, 5);
  assert.equal(
    filterOperations(contract.operations, "createUser", "").length,
    1,
  );
  assert.equal(
    filterOperations(contract.operations, "not-a-real-op", "").length,
    0,
  );
});

test("security semantics are explained without inventing runtime auth", () => {
  const scopes = contract.operations.find(
    (operation) => operation.operationId === "listScopes",
  )!;
  const create = contract.operations.find(
    (operation) => operation.operationId === "createUser",
  )!;
  const list = contract.operations.find(
    (operation) => operation.operationId === "listUsers",
  )!;

  assert.equal(
    securityLabel(scopes, contract.security, "zh-CN"),
    "显式关闭（security: []）",
  );
  assert.match(securityLabel(create, contract.security, "zh-CN"), /^显式：/);
  assert.match(securityLabel(list, contract.security, "zh-CN"), /^继承根级：/);
  // The chrome label follows the page Locale; the contract facts do not.
  assert.equal(
    securityLabel(scopes, contract.security, "en"),
    "Explicitly disabled (security: [])",
  );
  assert.match(securityLabel(create, contract.security, "en"), /^Explicit: /);
  assert.deepEqual(effectiveSecurity(create, contract.security).requirements, [
    { oauth2: ["users.write"] },
    { bearerAuth: [] },
  ]);
  assert.equal(
    requirementLabel({ oauth2: ["users.write"], bearerAuth: [] }, "zh-CN"),
    "bearerAuth 且 oauth2（users.write）",
  );
});

test("types, constraints and schema usage stay contract-derived", () => {
  const userList = contract.schemas.find(
    (schema) => schema.name === "UserList",
  )!;
  assert.deepEqual(
    userList.properties.map((property) => property.name),
    ["items", "nextCursor"],
  );
  assert.equal(typeLabel(userList.properties[0]), "array");
  assert.equal(userList.properties[1].nullable, true);
  assert.equal(schemaAnchor("CreateUserRequest"), "schema-createuserrequest");

  const usage = schemaUsage(contract);
  assert.deepEqual(usage.get("User"), { request: false, response: true });
  assert.deepEqual(usage.get("CreateUserRequest"), {
    request: true,
    response: false,
  });
  assert.deepEqual(usage.get("ApiError"), { request: false, response: true });

  const create = contract.schemas.find(
    (schema) => schema.name === "CreateUserRequest",
  )!;
  const name = create.properties.find((property) => property.name === "name")!;
  assert.deepEqual(constraintLabels(name, "zh-CN"), ["最短 2", "最长 64"]);
  assert.deepEqual(constraintLabels(name, "en"), [
    "Min length 2",
    "Max length 64",
  ]);
  assert.deepEqual(schemaReferences(contract, "User").outbound, []);
});

test("request and response examples are deterministic placeholders", () => {
  const create = contract.operations.find(
    (operation) => operation.operationId === "createUser",
  )!;
  const example = JSON.parse(
    requestExample(contract, create) ?? "null",
  ) as Record<string, string>;
  assert.deepEqual(Object.keys(example).sort(), [
    "email",
    "locale",
    "name",
    "role",
  ]);
  assert.equal(example.email, "user@example.com");
  assert.equal(example.locale, "zh-CN");
  assert.equal(example.role, "admin");

  const created = primaryResponse(create)!;
  const response = JSON.parse(
    responseExample(contract, created) ?? "null",
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(response).sort(), [
    "createdAt",
    "email",
    "id",
    "name",
    "role",
  ]);
  assert.equal(response.createdAt, "2026-01-01T00:00:00Z");

  const remove = contract.operations.find(
    (operation) => operation.operationId === "deleteUser",
  )!;
  const noContent = primaryResponse(remove)!;
  assert.equal(responseExample(contract, noContent), null);
  assert.equal(responseHasBody(noContent), false);
});

test("four language samples derive from the same operation and payload", () => {
  const create = contract.operations.find(
    (operation) => operation.operationId === "createUser",
  )!;
  const samples = codeSamples(contract, create);
  assert.deepEqual(
    samples.map((sample) => sample.id),
    ["curl", "javascript", "python", "go"],
  );
  for (const sample of samples) {
    assert.ok(sample.code.includes("/users"), sample.id);
    assert.ok(/POST|requests\.post/.test(sample.code), sample.id);
  }
  assert.match(samples[0].code, /Bearer <TOKEN>/);
  assert.match(samples[0].code, /"email": "user@example\.com"/);
  assert.match(
    samples[1].code,
    /fetch\("https:\/\/api\.airplm\.example\.invalid\/v1\/users"/,
  );
  assert.match(samples[2].code, /requests\.post/);
  assert.match(samples[2].code, /"role": "admin"/);
  assert.ok(!samples[2].code.includes("True"), "no boolean in this sample");
  assert.match(samples[3].code, /package main/);
  assert.match(samples[3].code, /http\.NewRequest\("POST"/);

  const scopes = contract.operations.find(
    (operation) => operation.operationId === "listScopes",
  )!;
  assert.ok(
    !codeSamples(contract, scopes)[0].code.includes("Authorization"),
    "explicit security: [] must not generate credentials",
  );
});

test("empty security, missing schemas and unknown types render honest labels", () => {
  const synthetic: ApiDefinitionContract = {
    ...contract,
    schemas: [],
    security: [],
    servers: [],
    operations: [
      {
        method: "GET",
        path: "/empty",
        operationId: null,
        summary: null,
        description: null,
        deprecated: false,
        tags: [],
        parameters: [],
        requestBody: null,
        responses: [
          {
            status: "204",
            description: null,
            contentTypes: [],
            schema: {
              type: "unknown",
              format: null,
              nullable: false,
              ref: null,
              items: null,
            },
          },
        ],
        security: null,
        securityExplicit: false,
      },
    ],
  };
  assert.equal(
    operationGroups(synthetic, synthetic.operations, "zh-CN")[0].tag,
    "未分类",
  );
  assert.equal(
    operationGroups(synthetic, synthetic.operations, "en")[0].tag,
    "Untagged",
  );
  const operation: ApiContractOperation = synthetic.operations[0];
  assert.equal(
    securityLabel(operation, synthetic.security, "zh-CN"),
    "未声明（匿名）",
  );
  assert.equal(requestExample(synthetic, operation), null);
  assert.match(
    codeSamples(synthetic, operation)[0].code,
    /\{BASE_URL\}\/empty/,
  );
  assert.equal(validationStateLabel("valid", "zh-CN"), "校验通过");
  assert.equal(validationStateLabel("warning", "zh-CN"), "含告警");
  assert.equal(validationStateLabel("valid", "en"), "Valid");
  assert.equal(
    requestBodySchema(synthetic, {
      required: true,
      description: null,
      contentTypes: ["application/json"],
      schema: {
        type: "object",
        format: null,
        nullable: false,
        ref: "Missing",
        items: null,
      },
    }),
    null,
  );
});

test("nestedPropertyRows expands nested schema refs and folds cycles", () => {
  const cyclicContract: ApiDefinitionContract = {
    ...contract,
    schemas: [
      {
        name: "Parent",
        type: "object",
        format: null,
        nullable: false,
        description: null,
        deprecated: false,
        required: ["child"],
        allOf: [],
        oneOf: [],
        anyOf: [],
        cycle: true,
        properties: [
          {
            name: "child",
            type: "object",
            format: null,
            nullable: false,
            ref: "Child",
            required: true,
            readOnly: false,
            deprecated: false,
            description: null,
            enum: [],
            constraints: {
              minLength: null,
              maxLength: null,
              minimum: null,
              maximum: null,
              pattern: null,
              default: null,
            },
            cycle: false,
          },
        ],
      },
      {
        name: "Child",
        type: "object",
        format: null,
        nullable: false,
        description: null,
        deprecated: false,
        required: [],
        allOf: [],
        oneOf: [],
        anyOf: [],
        cycle: true,
        properties: [
          {
            name: "title",
            type: "string",
            format: null,
            nullable: false,
            ref: null,
            required: false,
            readOnly: false,
            deprecated: false,
            description: null,
            enum: [],
            constraints: {
              minLength: null,
              maxLength: null,
              minimum: null,
              maximum: null,
              pattern: null,
              default: null,
            },
            cycle: false,
          },
          {
            name: "backToParent",
            type: "object",
            format: null,
            nullable: true,
            ref: "Parent",
            required: false,
            readOnly: false,
            deprecated: false,
            description: null,
            enum: [],
            constraints: {
              minLength: null,
              maxLength: null,
              minimum: null,
              maximum: null,
              pattern: null,
              default: null,
            },
            cycle: true,
          },
        ],
      },
    ],
  };
  const rows = nestedPropertyRows(
    cyclicContract,
    cyclicContract.schemas[0],
    "zh-CN",
  );
  assert.deepEqual(
    rows.map((r) => ({
      path: r.path,
      depth: r.depth,
      cycleFolded: r.cycleFolded,
    })),
    [
      { path: "child", depth: 0, cycleFolded: false },
      { path: "child.title", depth: 1, cycleFolded: false },
      { path: "child.backToParent", depth: 1, cycleFolded: true },
    ],
  );
});
