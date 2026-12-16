import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ZH_CONSTRAINT_FORMATTER,
  buildCoreSampleCandidates,
  buildNestedPropertyRows,
  buildSampleValueForSchema,
  buildSampleValueForTypeRef,
  buildSchemaFieldTree,
  buildTypeRefFieldTree,
  buildTypeRefPropertyRows,
  flattenSchemaFieldTree,
  formatConstraintLabels,
  formatTypeSignature,
  isJsonMediaType,
  parameterEnumValues,
  preferredMediaIndex,
  referencingOperations,
  resolveMediaTypes,
  schemaReferences,
  schemaUsage,
  typeLabel,
  type ApiDefinitionContract,
} from "../src/index.ts";

const sampleContract: ApiDefinitionContract = {
  apiVersion: "2026.1",
  openapiVersion: "3.1.0",
  tags: [{ name: "jobs", description: "Jobs", operationCount: 1 }],
  securitySchemes: [],
  security: [],
  servers: [{ url: "https://api.example.invalid/v1", description: null }],
  unresolvedReferences: [],
  operations: [
    {
      method: "POST",
      path: "/jobs",
      operationId: "createJob",
      summary: "Create job",
      description: null,
      deprecated: false,
      tags: ["jobs"],
      security: null,
      securityExplicit: false,
      parameters: [
        {
          name: "statuses",
          in: "query",
          required: false,
          deprecated: false,
          description: null,
          schema: {
            type: "array",
            format: null,
            nullable: false,
            ref: null,
            items: {
              type: "string",
              format: null,
              nullable: false,
              ref: "JobStatus",
              items: null,
            },
          },
        },
      ],
      requestBody: {
        required: true,
        description: null,
        contentTypes: ["multipart/form-data", "application/problem+json"],
        schema: {
          type: "object",
          format: null,
          nullable: false,
          ref: "CreateJobInput",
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
            contentType: "application/problem+json",
            schema: {
              type: "object",
              format: null,
              nullable: false,
              ref: "CreateJobInput",
              items: null,
            },
            examples: [
              {
                name: "namedOne",
                summary: "Named sample",
                description: null,
                value: { id: "01950000-0000-7000-8000-000000000001" },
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
            ref: "Node",
            items: null,
          },
        },
      ],
    },
  ],
  schemas: [
    {
      name: "JobStatus",
      type: "string",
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
      enum: ["queued", "running"],
    },
    {
      name: "BaseEntity",
      type: "object",
      format: null,
      nullable: false,
      description: null,
      deprecated: false,
      required: ["id"],
      properties: [
        {
          name: "id",
          type: "string",
          format: "uuid",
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
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
    },
    {
      name: "CreateJobInput",
      type: "object",
      format: null,
      nullable: false,
      description: null,
      deprecated: false,
      required: ["createdAt"],
      allOf: ["BaseEntity"],
      oneOf: [],
      anyOf: [],
      cycle: false,
      properties: [
        {
          name: "createdAt",
          type: "string",
          format: "date-time",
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
    {
      name: "Node",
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
          name: "child",
          type: "object",
          format: null,
          nullable: true,
          ref: "Node",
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

test("formatConstraintLabels preserves canonical 13-constraint order with default 13th/last", () => {
  const full = {
    minLength: 2,
    maxLength: 64,
    minimum: 1,
    maximum: 99,
    pattern: "^[a-z]+$",
    default: "abc",
    minItems: 1,
    maxItems: 10,
    uniqueItems: true,
    exclusiveMinimum: 0,
    exclusiveMaximum: 100,
    multipleOf: 5,
    const: "fixed",
  };
  const labels = formatConstraintLabels(full, DEFAULT_ZH_CONSTRAINT_FORMATTER);
  assert.deepEqual(labels, [
    "常量 fixed",
    "最短 2",
    "最长 64",
    "最小 1",
    "> 0",
    "最大 99",
    "< 100",
    "倍数 5",
    "最少元素 1",
    "最多元素 10",
    "元素唯一",
    "模式 ^[a-z]+$",
    "默认 abc",
  ]);
});

test("unified schema tree builds hierarchical tree and projects identical flattened rows with cycle folding", () => {
  const tree = buildSchemaFieldTree(sampleContract, "CreateJobInput");
  assert.deepEqual(
    tree.map((n) => n.key),
    ["CreateJobInput.id", "CreateJobInput.createdAt"],
  );
  const rows = buildNestedPropertyRows(
    sampleContract,
    sampleContract.schemas.find((s) => s.name === "CreateJobInput")!,
  );
  assert.deepEqual(
    rows.map((r) => r.path),
    ["id", "createdAt"],
  );
  assert.deepEqual(rows, flattenSchemaFieldTree(tree));

  const nodeTree = buildSchemaFieldTree(sampleContract, "Node");
  assert.equal(nodeTree[0].cycleFolded, true);
  assert.equal(nodeTree[0].children.length, 0);

  const inlineRows = buildTypeRefPropertyRows(
    sampleContract,
    sampleContract.operations[0].requestBody!.mediaTypes![0].schema,
  );
  assert.equal(inlineRows[0].property.name, "file");
  assert.equal(
    buildTypeRefFieldTree(
      sampleContract,
      sampleContract.operations[0].requestBody!.mediaTypes![0].schema,
    )[0].name,
    "file",
  );
});

test("graph helpers, media/enum resolution, unified scalar defaults, and sample candidate precedence align", () => {
  assert.equal(typeLabel(sampleContract.schemas[1]), "object");
  assert.equal(
    formatTypeSignature(sampleContract.schemas[1].properties[0]),
    "string<uuid>",
  );
  assert.equal(isJsonMediaType("application/problem+json"), true);
  assert.equal(isJsonMediaType("multipart/form-data"), false);

  const media = resolveMediaTypes(sampleContract.operations[0].requestBody!);
  assert.equal(preferredMediaIndex(media), 1);

  // Supports items.ref enum resolution
  assert.deepEqual(
    parameterEnumValues(
      sampleContract,
      sampleContract.operations[0].parameters[0],
    ),
    ["queued", "running"],
  );

  // Graph & usage tracking
  const usage = schemaUsage(sampleContract);
  assert.deepEqual(usage.get("CreateJobInput"), {
    request: true,
    response: false,
  });
  assert.deepEqual(usage.get("Node"), {
    request: false,
    response: true,
  });
  assert.equal(referencingOperations(sampleContract, "Node").length, 1);
  assert.deepEqual(schemaReferences(sampleContract, "BaseEntity").inbound, [
    "CreateJobInput",
  ]);

  // Unified scalar defaults: uuid + date-time
  const sample = buildSampleValueForSchema(
    sampleContract,
    "CreateJobInput",
  ) as Record<string, string>;
  assert.equal(sample.id, "01950000-0000-7000-8000-000000000001");
  assert.equal(sample.createdAt, "2026-01-01T00:00:00Z");

  // Native example takes precedence over generated fallback
  const named = buildCoreSampleCandidates(sampleContract, media[1].schema, {
    mediaExamples: media[1].examples,
  });
  assert.equal(named[0].sourceKind, "native");

  const generated = buildSampleValueForTypeRef(
    sampleContract,
    media[1].schema,
  ) as Record<string, string>;
  assert.equal(generated.id, "01950000-0000-7000-8000-000000000001");
});
