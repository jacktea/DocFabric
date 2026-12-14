// P6-T006 unit tests: every reader derivation must come from one frozen
// api-payload; identity/digest mismatches are hard failures, and examples are
// deterministic contract-derived documentation rather than runnable clients.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import { renderMarkdownPageDetails } from "../lib/aiDistribution.ts";
import {
  loadApiPayload,
  loadPublicationFixture,
  type ReaderSource,
} from "../lib/loader.ts";
import { privatePayloadPlan } from "../lib/private.ts";
import { buildQuickSearchIndex } from "../lib/quickSearchServer.ts";
import { readerRouteProps, readerRoutes } from "../lib/routes.ts";
import {
  apiAlternative,
  apiEntriesForLocale,
  apiIndexRoute,
  buildApiSubpageIndex,
  buildSampleCandidates,
  codeSamples,
  constraintLabels,
  effectiveSecurity,
  filterOperations,
  formatTypeSignature,
  isJsonMediaType,
  isNonObjectSchema,
  nestedPropertyRows,
  operationGroups,
  parameterConstraints,
  parameterEnumValues,
  parameterExampleText,
  preferredMediaIndex,
  primaryResponse,
  referencingOperations,
  requestBodySchema,
  requestExample,
  requirementLabel,
  resolveMediaTypes,
  responseExample,
  responseHasBody,
  schemaAnchor,
  schemaReferences,
  schemaSummaryMeta,
  schemaUsage,
  securityLabel,
  shouldCollapseSchemas,
  shouldCollapseTagGroups,
  shouldSplitApiPages,
  typeLabel,
  typeRefPropertyRows,
  typeRefSchemaName,
  validationStateLabel,
} from "../lib/api.ts";
import {
  isSafeMarkdownUrl,
  markdownPlainText,
  parseSafeMarkdown,
  renderSafeMarkdownHtml,
} from "../lib/safeMarkdown.ts";
import type {
  ApiContractOperation,
  ApiDefinitionContract,
  ApiPayload,
  PublicationApi,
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

test("safeMarkdown neutralizes XSS/unsafe URLs and preserves snake_case identifiers", () => {
  assert.equal(isSafeMarkdownUrl("https://docs.example.com/a"), true);
  assert.equal(isSafeMarkdownUrl("#schema-aijob"), true);
  assert.equal(isSafeMarkdownUrl("/en/guide"), true);
  assert.equal(isSafeMarkdownUrl("//evil.example"), false);
  assert.equal(isSafeMarkdownUrl("javascript:alert(1)"), false);
  assert.equal(isSafeMarkdownUrl("data:text/html,<script>"), false);

  const md = [
    "# Overview",
    "",
    "Use `api_key_token` and pass user_id_token with *emphasis*.",
    "",
    "<script>alert(1)</script> [click](javascript:alert(1)) [ok](https://example.com)",
    "",
    "- item_one",
    "- item_two",
    "",
    "```json",
    '{"ok": true}',
    "```",
  ].join("\n");

  const html = renderSafeMarkdownHtml(md);
  assert.ok(!html.includes("<script>"), "raw script tag must be escaped");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("javascript:"), "unsafe protocol must not render");
  assert.ok(
    html.includes('href="https://example.com"'),
    "safe https link renders",
  );
  assert.ok(
    html.includes("user_id_token"),
    "snake_case identifier must stay intact",
  );
  assert.ok(
    !html.includes("<em>id</em>"),
    "snake_case middle segment must not turn into <em>",
  );
  assert.ok(html.includes("<em>emphasis</em>"));
  assert.ok(!html.includes("<h1"), "headings must not emit h1-h4 elements");
  assert.ok(html.includes("api-md-heading-major"));
  assert.ok(html.includes('<ul class="api-md-list">'));
  assert.ok(html.includes('<pre class="api-md-pre"><code data-lang="json">'));

  const blocks = parseSafeMarkdown("> quoted _word_\n\n1. first\n2. second");
  assert.equal(blocks[0].kind, "blockquote");
  assert.equal(blocks[1].kind, "ol");
  assert.equal(
    markdownPlainText("## Title\n\nHello `world`!"),
    "Title Hello world!",
  );
});

test("all 13 validation constraints and non-object models render faithfully", () => {
  const fullConstraints = {
    minLength: 3,
    maxLength: 64,
    minimum: 1,
    exclusiveMinimum: 0,
    maximum: 100,
    exclusiveMaximum: 101,
    multipleOf: 5,
    minItems: 1,
    maxItems: 10,
    uniqueItems: true,
    pattern: "^[a-z]+$",
    const: "fixed",
    default: "fixed",
  };
  assert.deepEqual(constraintLabels(fullConstraints, "zh-CN"), [
    "常量 fixed",
    "最短 3",
    "最长 64",
    "最小 1",
    "> 0",
    "最大 100",
    "< 101",
    "倍数 5",
    "最少元素 1",
    "最多元素 10",
    "元素唯一",
    "模式 ^[a-z]+$",
    "默认 fixed",
  ]);
  assert.deepEqual(constraintLabels(fullConstraints, "en"), [
    "Const fixed",
    "Min length 3",
    "Max length 64",
    "Min 1",
    "> 0",
    "Max 100",
    "< 101",
    "Multiple of 5",
    "Min items 1",
    "Max items 10",
    "Unique items",
    "Pattern ^[a-z]+$",
    "Default fixed",
  ]);

  const richContract: ApiDefinitionContract = {
    ...contract,
    schemas: [
      {
        name: "AiJobStatus",
        type: "enum",
        format: null,
        nullable: false,
        description: "Async job lifecycle state.",
        deprecated: false,
        required: [],
        properties: [],
        allOf: [],
        oneOf: [],
        anyOf: [],
        cycle: false,
        enum: ["queued", "running", "succeeded", "failed"],
      },
      {
        name: "AiJob",
        type: "object",
        format: null,
        nullable: false,
        description: null,
        deprecated: false,
        required: ["id", "status"],
        properties: [
          {
            name: "id",
            type: "string",
            format: "uuid",
            nullable: false,
            ref: null,
            required: true,
            readOnly: true,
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
            name: "status",
            type: "enum",
            format: null,
            nullable: false,
            ref: "AiJobStatus",
            required: true,
            readOnly: false,
            deprecated: false,
            description: null,
            enum: ["queued", "running", "succeeded", "failed"],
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
            name: "secretToken",
            type: "string",
            format: null,
            nullable: false,
            ref: null,
            required: false,
            readOnly: false,
            writeOnly: true,
            deprecated: false,
            description: "Write-only secret",
            enum: [],
            constraints: {
              minLength: 8,
              maxLength: null,
              minimum: null,
              maximum: null,
              pattern: null,
              default: null,
            },
            cycle: false,
            example: "tok_secret_123",
          },
        ],
        allOf: [],
        oneOf: [],
        anyOf: [],
        cycle: false,
      },
      {
        name: "AiJobList",
        type: "object",
        format: null,
        nullable: false,
        description: null,
        deprecated: false,
        required: ["items"],
        properties: [
          {
            name: "items",
            type: "array",
            format: null,
            nullable: false,
            ref: null,
            required: true,
            readOnly: false,
            deprecated: false,
            description: "Job list items",
            enum: [],
            constraints: {
              minLength: null,
              maxLength: null,
              minimum: null,
              maximum: null,
              pattern: null,
              default: null,
              maxItems: 50,
            },
            cycle: false,
            items: {
              type: "object",
              format: null,
              nullable: false,
              ref: "AiJob",
              items: null,
            },
          },
          {
            name: "meta",
            type: "object",
            format: null,
            nullable: true,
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
            additionalProperties: {
              type: "string",
              format: null,
              nullable: false,
              ref: null,
              items: null,
            },
          },
        ],
        allOf: [],
        oneOf: [],
        anyOf: [],
        cycle: false,
      },
      {
        name: "JobEvent",
        type: "union",
        format: null,
        nullable: false,
        description: null,
        deprecated: false,
        required: [],
        properties: [],
        allOf: [],
        oneOf: ["AiJob", "AiJobStatus"],
        anyOf: [],
        cycle: false,
        variantKind: "oneOf",
        variants: [
          {
            type: "object",
            format: null,
            nullable: false,
            ref: "AiJob",
            items: null,
          },
          {
            type: "object",
            format: null,
            nullable: false,
            ref: null,
            items: null,
            properties: [
              {
                name: "reason",
                type: "string",
                format: null,
                nullable: false,
                ref: null,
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
        ],
      },
      {
        name: "LabelMap",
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
        additionalProperties: {
          type: "string",
          format: null,
          nullable: false,
          ref: null,
          items: null,
        },
      },
      {
        name: "TagList",
        type: "array",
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
        items: {
          type: "enum",
          format: null,
          nullable: false,
          ref: "AiJobStatus",
          items: null,
        },
      },
    ],
    operations: [
      {
        method: "POST",
        path: "/ai/jobs",
        operationId: "createAiJob",
        summary: "Create AI job",
        description: "Creates an async **AI job**.",
        deprecated: false,
        tags: ["AI"],
        parameters: [
          {
            name: "status",
            in: "query",
            required: false,
            deprecated: false,
            description: "Filter by `status`",
            schema: {
              type: "enum",
              format: null,
              nullable: false,
              ref: "AiJobStatus",
              items: null,
            },
            example: "queued",
          },
        ],
        requestBody: {
          required: true,
          description: "Job payload",
          contentTypes: ["application/json", "multipart/form-data"],
          schema: {
            type: "object",
            format: null,
            nullable: false,
            ref: "AiJob",
            items: null,
          },
          mediaTypes: [
            {
              contentType: "multipart/form-data",
              schema: {
                type: "object",
                format: null,
                nullable: false,
                ref: null,
                items: null,
                properties: [
                  {
                    name: "file",
                    type: "string",
                    format: "binary",
                    nullable: false,
                    ref: null,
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
            },
            {
              contentType: "application/json",
              schema: {
                type: "object",
                format: null,
                nullable: false,
                ref: "AiJob",
                items: null,
              },
              examples: [
                {
                  name: "basic",
                  summary: "Basic queued job",
                  description: "Standard example",
                  value: { id: "job-1", status: "queued" },
                },
                {
                  name: "failed",
                  summary: "Failed job",
                  value: { id: "job-2", status: "failed" },
                },
              ],
            },
          ],
        },
        responses: [
          {
            status: "200",
            description: "OK",
            contentTypes: ["application/json"],
            schema: {
              type: "object",
              format: null,
              nullable: false,
              ref: "AiJobList",
              items: null,
            },
            headers: [
              {
                name: "X-Request-Id",
                required: true,
                deprecated: false,
                description: "Correlation id",
                schema: {
                  type: "string",
                  format: "uuid",
                  nullable: false,
                  ref: null,
                  items: null,
                },
                example: "req_123",
              },
            ],
            example: { items: [{ id: "job-9", status: "succeeded" }] },
          },
        ],
        security: [],
        securityExplicit: true,
      },
    ],
  };

  assert.equal(isNonObjectSchema(richContract.schemas[0]), true);
  assert.equal(isNonObjectSchema(richContract.schemas[1]), false);
  assert.equal(isNonObjectSchema(richContract.schemas[3]), true);
  assert.equal(isNonObjectSchema(richContract.schemas[4]), true);
  assert.equal(isNonObjectSchema(richContract.schemas[5]), true);

  assert.equal(
    schemaSummaryMeta(richContract.schemas[0], "zh-CN"),
    "enum · 4 个枚举值",
  );
  assert.equal(
    schemaSummaryMeta(richContract.schemas[4], "en"),
    "map<string, string> · Dictionary model",
  );
  assert.equal(
    schemaSummaryMeta(richContract.schemas[5], "en"),
    "array<AiJobStatus> · Array model",
  );
  assert.equal(typeLabel(richContract.schemas[3]), "AiJob | object");
  assert.equal(
    formatTypeSignature(richContract.schemas[1].properties[0]),
    "string<uuid>",
  );

  // Array items expansion in nestedPropertyRows
  const listRows = nestedPropertyRows(
    richContract,
    richContract.schemas[2],
    "zh-CN",
  );
  assert.equal(listRows[0].label, "array<AiJob>");
  assert.equal(listRows[0].refSchemaName, "AiJob");
  assert.equal(listRows[0].itemRef, "AiJob");
  assert.ok(listRows.some((r) => r.path === "items[].status"));
  assert.ok(
    listRows.some(
      (r) =>
        r.path === "items[].secretToken" &&
        r.property.writeOnly === true &&
        r.exampleText === "tok_secret_123",
    ),
  );
  assert.equal(
    listRows.find((r) => r.path === "meta")?.label,
    "map<string, string>",
  );

  // Parameter $ref enum / anchor / example resolution
  const op = richContract.operations[0];
  assert.equal(typeRefSchemaName(op.parameters[0].schema), "AiJobStatus");
  assert.deepEqual(parameterEnumValues(richContract, op.parameters[0]), [
    "queued",
    "running",
    "succeeded",
    "failed",
  ]);
  assert.deepEqual(
    parameterConstraints(richContract, op.parameters[0], "en"),
    [],
  );
  assert.equal(parameterExampleText(op.parameters[0]), "queued");

  // Multi Content-Type & native example priority
  const reqMedia = resolveMediaTypes(op.requestBody!);
  assert.equal(reqMedia.length, 2);
  assert.equal(preferredMediaIndex(reqMedia), 1);
  assert.equal(isJsonMediaType("application/problem+json"), true);
  assert.equal(isJsonMediaType("multipart/form-data"), false);

  const inlineRows = typeRefPropertyRows(
    richContract,
    reqMedia[0].schema,
    "en",
  );
  assert.equal(inlineRows.length, 1);
  assert.equal(inlineRows[0].property.name, "file");

  const candidates = buildSampleCandidates(richContract, reqMedia[1].schema, {
    mediaExamples: reqMedia[1].examples,
    locale: "en",
  });
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].sourceKind, "native");
  assert.deepEqual(JSON.parse(requestExample(richContract, op) ?? "{}"), {
    id: "job-1",
    status: "queued",
  });
  assert.deepEqual(
    JSON.parse(responseExample(richContract, op.responses[0]) ?? "{}"),
    { items: [{ id: "job-9", status: "succeeded" }] },
  );

  // Schema usage & references traverse items, variants, mediaTypes and response headers
  const richUsage = schemaUsage(richContract);
  assert.deepEqual(richUsage.get("AiJobStatus"), {
    request: true,
    response: false,
  });
  assert.deepEqual(richUsage.get("AiJob"), {
    request: true,
    response: false,
  });
  assert.deepEqual(richUsage.get("AiJobList"), {
    request: false,
    response: true,
  });
  assert.deepEqual(schemaReferences(richContract, "AiJobList").outbound, [
    "AiJob",
  ]);
  assert.deepEqual(schemaReferences(richContract, "JobEvent").outbound, [
    "AiJob",
    "AiJobStatus",
  ]);
  assert.equal(referencingOperations(richContract, "AiJobList").length, 1);
});

test("tag groups and schemas collapse only when contract exceeds threshold", () => {
  const manyOps: ApiContractOperation[] = Array.from(
    { length: 35 },
    (_, i) => ({
      ...contract.operations[0],
      path: `/items/${i}`,
      operationId: `op_${i}`,
      tags: [i < 20 ? "Alpha" : "Beta"],
    }),
  );
  const bigContract: ApiDefinitionContract = {
    ...contract,
    tags: [
      { name: "Alpha", description: null, operationCount: 20 },
      { name: "Beta", description: null, operationCount: 15 },
    ],
    operations: manyOps,
  };
  const groups = operationGroups(bigContract, bigContract.operations, "en");
  assert.equal(shouldCollapseTagGroups(groups, bigContract.operations), true);
  assert.equal(
    shouldCollapseTagGroups(
      operationGroups(contract, contract.operations, "en"),
      contract.operations,
    ),
    false,
  );
  assert.equal(shouldCollapseSchemas(contract.schemas), false);
});

test("SSG rendered ApiReference preserves legacy compatibility and Step 3 UX structure", () => {
  const normalDist = ensureSiteRendererBuild({
    mode: "fixture",
    fixture: "normal",
  });
  const apiHtml = fs.readFileSync(
    path.join(normalDist, "en/v1/api-users/index.html"),
    "utf8",
  );

  // Summary-first hierarchy in sidebar and main operation header
  assert.match(
    apiHtml,
    /<h3 class="api-op-title">\s*<a class="api-op-anchor-link" href="#op-/,
  );
  assert.match(apiHtml, /<a class="api-nav-link" href="#op-/);
  // Tag group <details> open by default for <= 30 ops
  assert.match(
    apiHtml,
    /<details class="api-tag-group" data-api-tag-group="用户管理" open>/,
  );
  // Safe Markdown container rendered
  assert.match(apiHtml, /class="api-md"/);
  // Expand/collapse controls present when >1 tag group
  assert.ok(apiHtml.includes("data-api-expand-all-tags"));
  assert.ok(apiHtml.includes("data-api-collapse-all-tags"));
  // Split structure/example view present
  assert.ok(apiHtml.includes("data-api-split-root"));
  assert.ok(apiHtml.includes('data-api-split-tab="split"'));
  // Parameter enum pills rendered inline
  assert.ok(apiHtml.includes("api-enum-pill"));
  // No misleading empty-property error
  assert.ok(!apiHtml.includes("未声明属性"));
});

test("large API contracts (1,000 operations + 50 schemas) split into per-endpoint and per-schema routes", () => {
  assert.equal(shouldSplitApiPages(contract), false);

  const manyOperations: ApiContractOperation[] = Array.from(
    { length: 1000 },
    (_, index) => ({
      method: index % 2 === 0 ? "GET" : "POST",
      path: `/v1/resources/${index}`,
      operationId: `op_${index}`,
      summary: `Operation ${index}`,
      description: `Detailed docs for operation ${index}`,
      deprecated: false,
      tags: [`Group${index % 10}`],
      parameters: [],
      requestBody: null,
      responses: [
        {
          status: "200",
          description: "OK",
          contentTypes: ["application/json"],
          schema: {
            type: "object",
            format: null,
            nullable: false,
            ref: `Model${index % 50}`,
            items: null,
          },
        },
      ],
      security: null,
      securityExplicit: false,
    }),
  );

  const manySchemas = Array.from({ length: 50 }, (_, index) => ({
    name: `Model${index}`,
    type: "object",
    format: null,
    nullable: false,
    description: `Schema model ${index}`,
    deprecated: false,
    cycle: false,
    required: ["id"],
    allOf: [],
    oneOf: [],
    anyOf: [],
    properties: [
      {
        name: "id",
        type: "string",
        format: "uuid",
        nullable: false,
        required: true,
        description: "Identifier",
        deprecated: false,
        readOnly: true,
        writeOnly: false,
        ref: null,
        items: null,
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
  }));

  const largeContract: ApiDefinitionContract = {
    ...contract,
    tags: Array.from({ length: 10 }, (_, idx) => ({
      name: `Group${idx}`,
      description: null,
      operationCount: 100,
    })),
    operations: manyOperations,
    schemas: manySchemas,
  };
  assert.equal(shouldSplitApiPages(largeContract), true);

  const docText =
    "openapi: 3.1.0\ninfo:\n  title: Large API\n  version: 1.0.0\n";
  const docBytes = Buffer.from(docText, "utf8");
  const docSha = crypto.createHash("sha256").update(docBytes).digest("hex");
  const largePayload: ApiPayload = {
    schema: "api-payload",
    version: 1,
    projectId: "prj_large",
    apiDefinitionId: "api_large",
    definitionRevision: 1,
    apiVersion: "1.0.0",
    openapiVersion: "3.1.0",
    sourceFormat: "yaml",
    title: "Large API",
    description: "Thousand endpoint API contract",
    locale: { target: "en", actual: "en", fallback: false },
    validationState: "valid",
    document: docText,
    documentSha256: docSha,
    documentByteSize: docBytes.length,
    contract: largeContract,
  };
  const payloadBytes = Buffer.from(JSON.stringify(largePayload), "utf8");
  const payloadSha = crypto
    .createHash("sha256")
    .update(payloadBytes)
    .digest("hex");

  const apiEntry: PublicationApi = {
    scope: "project",
    projectId: "prj_large",
    apiDefinitionId: "api_large",
    definitionRevision: 1,
    apiVersion: "1.0.0",
    locale: { target: "en", actual: "en", fallback: false },
    audience: "Public",
    title: "Large API",
    route: "/en/api/large",
    payload: {
      path: "apis/large.json",
      sha256: payloadSha,
      mediaType: "application/json",
    },
  };

  const manifest: PublicationManifest = {
    schema: "publication",
    version: 3,
    publicationId: "pub_large",
    site: {
      siteId: "site_large",
      projectId: "prj_large",
      name: "Large Site",
      access: { mode: "public" },
    },
    theme: {
      name: "default",
      tokens: {
        brandPrimary: "#2563EB",
        brandPrimaryDark: "#60A5FA",
        surfacePage: "#FFFFFF",
        surfacePageDark: "#0B0F17",
        textPrimary: "#0F172A",
        textPrimaryDark: "#F1F5F9",
        surfaceSidebar: "#F8FAFC",
        surfaceSidebarDark: "#111827",
      },
    },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    navigation: [{ targetLocale: "en", items: [] }],
    documents: [],
    excerpts: [],
    snippets: [],
    faqs: [],
    apis: [apiEntry],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };

  const source: ReaderSource = {
    mode: "private",
    buildId: null,
    publicationId: "pub_large",
    effectiveTheme: null,
    assetPrefix: "/assets",
    manifest,
    payloads: new Map([[apiEntry.payload.path, payloadBytes]]),
  };

  const subIndex = buildApiSubpageIndex(apiEntry, largeContract);
  assert.equal(subIndex.operationRoutes.length, 1000);
  assert.equal(subIndex.schemaRoutes.length, 50);
  assert.equal(new Set(subIndex.operationRoutes).size, 1000);
  assert.equal(new Set(subIndex.schemaRoutes).size, 50);

  const routes = readerRoutes(source);
  // overview + apiIndex + schemas directory + 1,000 operations + 50 schemas
  assert.equal(routes.length, 1053);

  const op999Route = subIndex.operationRoutes[999]!;
  const opProps = readerRouteProps(source, op999Route);
  assert.equal(opProps?.api?.apiDefinitionId, "api_large");
  assert.deepEqual(opProps?.apiPage, {
    kind: "operation",
    operationIndex: 999,
  });

  const schemasProps = readerRouteProps(source, subIndex.schemasRoute);
  assert.deepEqual(schemasProps?.apiPage, { kind: "schemas" });

  const schemaProps = readerRouteProps(source, subIndex.schemaRoutes[12]!);
  assert.deepEqual(schemaProps?.apiPage, { kind: "schema", schemaIndex: 12 });

  assert.equal(
    readerRouteProps(source, "/en/api/large/op-99999-missing"),
    null,
  );

  // Private runtime payload plan resolves API pin from subpage route prefix
  const plan = privatePayloadPlan(manifest, op999Route);
  assert.equal(plan.apiPins.length, 1);
  assert.equal(plan.apiPins[0]?.path, apiEntry.payload.path);

  // Quick search points to per-endpoint subpages instead of giant single-page hash
  const searchItems = buildQuickSearchIndex(source);
  const opSearch = searchItems.find(
    (item) => item.kind === "api_operation" && item.title === "Operation 999",
  );
  assert.equal(opSearch?.route, op999Route);

  // Markdown endpoint for a single operation emits only that endpoint
  const opMarkdown = renderMarkdownPageDetails(source, `${op999Route}.md`);
  assert.ok(opMarkdown);
  assert.ok(opMarkdown.markdown.includes("Operation 999"));
  assert.ok(!opMarkdown.markdown.includes("Operation 0"));
  assert.ok(opMarkdown.markdown.length < 2000);
});
