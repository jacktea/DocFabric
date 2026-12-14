import type {
  ApiContractOperation,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "./apiContractTypes.ts";

export interface FixtureContractSource {
  apiDefinitionId: string;
  revision: number;
  apiVersion: string;
  openapiVersion: string;
  document: string;
}

/**
 * P6-T004 demo fixture：真实端点由后端归一化，这里对同一份演示原文给出
 * 确定性的只读模型，供 admin-web demo 与单测使用。
 */
export function fixtureApiContract(
  source: FixtureContractSource,
): ApiDefinitionContract {
  const canned =
    source.apiDefinitionId === "api-airplm-contract"
      ? source.revision === 2
        ? richContract
        : source.revision === 1
          ? invalidContract
          : undefined
      : source.apiDefinitionId === "api-fidelity-contract"
        ? fidelityShowcaseContract
        : undefined;
  if (canned) {
    return {
      ...canned,
      apiDefinitionId: source.apiDefinitionId,
      revision: source.revision,
      apiVersion: source.apiVersion || canned.apiVersion,
      openapiVersion: source.openapiVersion || canned.openapiVersion,
    };
  }
  return simpleContract(source);
}

function simpleContract(source: FixtureContractSource): ApiDefinitionContract {
  const document = source.document;
  const operations: ApiContractOperation[] = [];
  const tags: string[] = [];
  const schemas: ApiContractSchema[] = [];
  const tagDescriptions = new Map<string, string>();
  let section = "";
  let path = "";
  let operation: ApiContractOperation | null = null;
  let operationTags = false;
  let response: { status: string; description: string | null } | null = null;
  let schema: ApiContractSchema | null = null;
  let property: ApiContractSchemaProperty | null = null;
  let rootTag = "";

  for (const line of document.split("\n")) {
    const indent = line.length - line.trimStart().length;
    const text = line.trim();
    if (!text || text.startsWith("#")) {
      continue;
    }
    if (indent === 0) {
      section = text.replace(/:$/, "");
      path = "";
      operation = null;
      schema = null;
      rootTag = "";
      continue;
    }
    if (section === "tags") {
      if (indent === 2 && text.startsWith("- name:")) {
        rootTag = text.slice(7).trim();
        tags.push(rootTag);
      } else if (indent === 4 && text.startsWith("description:")) {
        if (rootTag) {
          tagDescriptions.set(rootTag, text.slice(12).trim());
        }
      }
      continue;
    }
    if (section === "paths") {
      if (indent === 2 && text.startsWith("/")) {
        path = text.replace(/:$/, "");
        operation = null;
        continue;
      }
      if (
        indent === 4 &&
        /^(get|put|post|delete|options|head|patch|trace):$/.test(text)
      ) {
        operation = {
          method: text.slice(0, -1).toUpperCase(),
          path,
          operationId: null,
          summary: null,
          description: null,
          deprecated: false,
          tags: [],
          parameters: [],
          requestBody: null,
          responses: [],
          security: null,
          securityExplicit: false,
        };
        operations.push(operation);
        operationTags = false;
        response = null;
        continue;
      }
      if (!operation) {
        continue;
      }
      if (indent === 6) {
        if (text === "tags:") {
          operationTags = true;
        } else if (!text.startsWith("- ")) {
          operationTags = false;
          if (text.startsWith("operationId:")) {
            operation.operationId = text.slice(12).trim();
          } else if (text.startsWith("summary:")) {
            operation.summary = text.slice(8).trim();
          } else if (text.startsWith("description:")) {
            operation.description = text.slice(12).trim();
          } else if (text.startsWith("deprecated:")) {
            operation.deprecated = text.slice(11).trim() === "true";
          } else if (text.startsWith("security:")) {
            operation.securityExplicit = true;
            operation.security = [];
          }
        }
      } else if (indent === 8 && operationTags && text.startsWith("- ")) {
        operation.tags.push(text.slice(2).trim());
      } else if (indent === 8 && /^"[0-9]{3}":$/.test(text)) {
        response = { status: text.slice(1, 4), description: null };
        operation.responses.push({
          status: response.status,
          description: null,
          contentTypes: [],
          schema: unknownType(),
        });
      } else if (indent === 10 && response && text.startsWith("description:")) {
        response.description = text.slice(12).trim();
        const target = operation.responses[operation.responses.length - 1];
        target.description = response.description;
      }
      continue;
    }
    if (section === "schemas") {
      if (indent === 4 && text.endsWith(":")) {
        schema = {
          name: text.slice(0, -1),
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
        };
        schemas.push(schema);
        property = null;
        continue;
      }
      if (!schema) {
        continue;
      }
      if (indent === 6 && text.startsWith("description:")) {
        schema.description = text.slice(12).trim();
      } else if (indent === 6 && text.startsWith("type:")) {
        schema.type = text.slice(5).trim();
      } else if (indent === 6 && text.startsWith("deprecated:")) {
        schema.deprecated = text.slice(11).trim() === "true";
      } else if (indent === 8 && text.endsWith(":") && !text.startsWith("- ")) {
        property = {
          name: text.slice(0, -1),
          type: "unknown",
          format: null,
          nullable: false,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: null,
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        };
        schema.properties.push(property);
      } else if (indent === 10 && property) {
        if (text.startsWith("type:")) {
          property.type = text.slice(5).trim();
        } else if (text.startsWith("format:")) {
          property.format = text.slice(7).trim();
        } else if (text.startsWith("description:")) {
          property.description = text.slice(12).trim();
        }
      }
      continue;
    }
  }

  const tagCounts = new Map<string, number>();
  for (const entry of operations) {
    for (const name of entry.tags) {
      tagCounts.set(name, (tagCounts.get(name) ?? 0) + 1);
    }
  }
  const declared = tags.map((name) => ({
    name,
    description: tagDescriptions.get(name) ?? null,
    operationCount: tagCounts.get(name) ?? 0,
  }));
  for (const [name, count] of tagCounts) {
    if (!declared.some((entry) => entry.name === name)) {
      declared.push({ name, description: null, operationCount: count });
    }
  }

  return {
    apiDefinitionId: source.apiDefinitionId,
    revision: source.revision,
    apiVersion: source.apiVersion,
    openapiVersion: source.openapiVersion,
    tags: declared,
    operations,
    schemas,
    securitySchemes: [],
    security: [],
    servers: [],
    unresolvedReferences: [],
  };
}

function emptyConstraints(): ApiContractSchemaProperty["constraints"] {
  return {
    minLength: null,
    maxLength: null,
    minimum: null,
    maximum: null,
    pattern: null,
    default: null,
  };
}

function unknownType(): ApiContractTypeRef {
  return {
    type: "unknown",
    format: null,
    nullable: false,
    ref: null,
    items: null,
  };
}

const richContract: ApiDefinitionContract = {
  apiDefinitionId: "api-airplm-contract",
  revision: 2,
  apiVersion: "2.1.0",
  openapiVersion: "3.1.0",
  tags: [
    { name: "pets", description: "宠物资源接口。", operationCount: 2 },
    { name: "admin", description: null, operationCount: 1 },
  ],
  operations: [
    {
      method: "GET",
      path: "/pets",
      operationId: "listPets",
      summary: "列出宠物",
      description: "支持按名称过滤。",
      deprecated: false,
      tags: ["pets"],
      parameters: [
        {
          name: "limit",
          in: "query",
          required: false,
          deprecated: false,
          description: "可选；OpenAPI 3.1 可空整数。",
          schema: {
            type: "integer",
            format: "int32",
            nullable: true,
            ref: null,
            items: null,
            constraints: {
              ...emptyConstraints(),
              minimum: 1,
              maximum: 100,
              default: "20",
            },
          },
          example: 20,
        },
      ],
      requestBody: null,
      responses: [
        {
          status: "200",
          description: "宠物列表",
          contentTypes: ["application/json"],
          schema: {
            type: "array",
            format: null,
            nullable: false,
            ref: null,
            items: {
              type: "object",
              format: null,
              nullable: false,
              ref: "Pet",
              items: null,
            },
          },
          headers: [
            {
              name: "X-Total-Count",
              required: true,
              deprecated: false,
              description: "当前条件匹配的总记录数。",
              schema: {
                type: "integer",
                format: "int64",
                nullable: false,
                ref: null,
                items: null,
              },
              example: 42,
            },
          ],
        },
      ],
      security: null,
      securityExplicit: false,
    },
    {
      method: "POST",
      path: "/pets",
      operationId: "createPet",
      summary: "创建宠物",
      description: "显式关闭鉴权，仅用于契约演示。",
      deprecated: true,
      tags: ["pets", "admin"],
      parameters: [],
      requestBody: {
        required: true,
        description: "新宠物。",
        contentTypes: ["application/json"],
        schema: {
          type: "object",
          format: null,
          nullable: false,
          ref: "Pet",
          items: null,
        },
      },
      responses: [
        {
          status: "201",
          description: "已创建",
          contentTypes: ["application/json"],
          schema: {
            type: "object",
            format: null,
            nullable: false,
            ref: "Pet",
            items: null,
          },
        },
      ],
      security: [],
      securityExplicit: true,
    },
    {
      method: "GET",
      path: "/admin",
      operationId: "adminInfo",
      summary: "管理信息",
      description: null,
      deprecated: false,
      tags: [],
      parameters: [],
      requestBody: null,
      responses: [
        {
          status: "200",
          description: "OK",
          contentTypes: [],
          schema: unknownType(),
        },
      ],
      security: null,
      securityExplicit: false,
    },
  ],
  schemas: [
    {
      name: "Pet",
      type: "object",
      format: null,
      nullable: false,
      description: "宠物实体。",
      deprecated: false,
      required: ["id"],
      properties: [
        {
          name: "id",
          type: "integer",
          format: "int64",
          nullable: false,
          ref: null,
          required: true,
          readOnly: true,
          deprecated: false,
          description: null,
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        },
        {
          name: "name",
          type: "string",
          format: null,
          nullable: true,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "显示名称。",
          enum: ["dog", "cat"],
          constraints: {
            ...emptyConstraints(),
            maxLength: 120,
          },
          cycle: false,
        },
        {
          name: "owner",
          type: "object",
          format: null,
          nullable: false,
          ref: "Owner",
          required: false,
          readOnly: false,
          deprecated: false,
          description: null,
          enum: [],
          constraints: emptyConstraints(),
          cycle: true,
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: true,
    },
    {
      name: "Owner",
      type: "object",
      format: null,
      nullable: false,
      description: "归属人；与 Pet 形成循环引用。",
      deprecated: false,
      required: [],
      properties: [
        {
          name: "pet",
          type: "object",
          format: null,
          nullable: false,
          ref: "Pet",
          required: false,
          readOnly: false,
          deprecated: false,
          description: null,
          enum: [],
          constraints: emptyConstraints(),
          cycle: true,
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: true,
    },
    {
      name: "AuditEvent",
      type: "object",
      format: null,
      nullable: false,
      description: "已弃用的审计事件。",
      deprecated: true,
      required: [],
      properties: [
        {
          name: "kind",
          type: "string",
          format: null,
          nullable: true,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: true,
          description: "旧字段。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
    },
  ],
  securitySchemes: [
    {
      name: "bearerAuth",
      type: "http",
      description: "标准 Bearer 令牌。",
      deprecated: false,
      scheme: "bearer",
      bearerFormat: "JWT",
      in: null,
      paramName: null,
      flows: [],
      openIdConnectUrl: null,
    },
    {
      name: "oauth2",
      type: "oauth2",
      description: "授权码流程。",
      deprecated: false,
      scheme: null,
      bearerFormat: null,
      in: null,
      paramName: null,
      flows: [
        {
          name: "authorizationCode",
          authorizationUrl: "https://auth.example.com/authorize",
          tokenUrl: "https://auth.example.com/token",
          refreshUrl: null,
          scopes: [
            { name: "read", description: "读取宠物" },
            { name: "write", description: "写入宠物" },
          ],
        },
      ],
      openIdConnectUrl: null,
    },
  ],
  security: [{ bearerAuth: [] }, { oauth2: ["read"] }],
  servers: [
    { url: "https://api.airplm.example.com/v1", description: "演示环境" },
  ],
  unresolvedReferences: [],
};

const invalidContract: ApiDefinitionContract = {
  apiDefinitionId: "api-airplm-contract",
  revision: 1,
  apiVersion: "2.0.0",
  openapiVersion: "3.1.0",
  tags: [{ name: "legacy", description: null, operationCount: 1 }],
  operations: [
    {
      method: "GET",
      path: "/legacy/export",
      operationId: "legacyExport",
      summary: "旧版导出",
      description: null,
      deprecated: true,
      tags: ["legacy"],
      parameters: [],
      requestBody: null,
      responses: [
        {
          status: "200",
          description: "OK",
          contentTypes: [],
          schema: unknownType(),
        },
      ],
      security: null,
      securityExplicit: false,
    },
  ],
  schemas: [
    {
      name: "ExportJob",
      type: "object",
      format: null,
      nullable: false,
      description: "导出任务。",
      deprecated: false,
      required: [],
      properties: [
        {
          name: "result",
          type: "unknown",
          format: null,
          nullable: false,
          ref: "#/components/schemas/Missing",
          required: false,
          readOnly: false,
          deprecated: false,
          description: "引用了不存在的模型。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
    },
  ],
  securitySchemes: [],
  security: [],
  servers: [],
  unresolvedReferences: [
    {
      path: "#/components/schemas/ExportJob/properties/result",
      ref: "#/components/schemas/Missing",
    },
  ],
};

export const CONTRACT_FIXTURE_DEFINITION_ID = "api-airplm-contract";

/**
 * Step 2 契约保真全特性展示夹具：覆盖顶层枚举、标量别名、顶层数组、字典、
 * 联合/组合分支、数组 items 对象展开、内联嵌套对象、13 项全量约束、
 * 原生 example/examples、多 Content-Type、响应 Headers 与 Markdown 描述。
 */
export const fidelityShowcaseContract: ApiDefinitionContract = {
  apiDefinitionId: "api-fidelity-contract",
  revision: 1,
  apiVersion: "3.0.0",
  openapiVersion: "3.1.0",
  tags: [
    {
      name: "ai-jobs",
      description: "异步 AI 任务管理接口。",
      operationCount: 2,
    },
  ],
  operations: [
    {
      method: "GET",
      path: "/ai/jobs",
      operationId: "listAiJobs",
      summary: "分页查询 AI 任务",
      description:
        "按任务 `status` 与 `kind` 过滤任务。\n\n- 支持游标分页\n- 详见 [分页约定](https://docs.example.com/pagination)",
      deprecated: false,
      tags: ["ai-jobs"],
      parameters: [
        {
          name: "status",
          in: "query",
          required: false,
          deprecated: false,
          description: "任务状态筛选（引用 `AiJobStatus` 枚举）。",
          schema: {
            type: "string",
            format: null,
            nullable: false,
            ref: "AiJobStatus",
            items: null,
            enum: ["queued", "running", "succeeded", "failed"],
          },
          example: "running",
        },
        {
          name: "kind",
          in: "query",
          required: true,
          deprecated: false,
          description: "任务类别。",
          schema: {
            type: "string",
            format: null,
            nullable: false,
            ref: null,
            items: null,
            enum: ["guide", "faq"],
            constraints: {
              ...emptyConstraints(),
              default: "guide",
            },
          },
        },
      ],
      requestBody: null,
      responses: [
        {
          status: "200",
          description: "返回 **AI 任务列表** 与限流响应头。",
          contentTypes: ["application/json", "application/problem+json"],
          schema: {
            type: "array",
            format: null,
            nullable: false,
            ref: null,
            items: {
              type: "object",
              format: null,
              nullable: false,
              ref: "AiJob",
              items: null,
            },
          },
          mediaTypes: [
            {
              contentType: "application/json",
              schema: {
                type: "array",
                format: null,
                nullable: false,
                ref: null,
                items: {
                  type: "object",
                  format: null,
                  nullable: false,
                  ref: "AiJob",
                  items: null,
                },
              },
              examples: [
                {
                  name: "runningList",
                  summary: "运行中任务列表",
                  description: "包含一条处于 `running` 状态的任务。",
                  value: [
                    {
                      id: "01950000-0000-7000-8000-000000000010",
                      status: "running",
                      progress: 45.5,
                    },
                  ],
                },
                {
                  name: "emptyList",
                  summary: "空列表",
                  value: [],
                },
              ],
            },
            {
              contentType: "application/problem+json",
              schema: {
                type: "object",
                format: null,
                nullable: false,
                ref: null,
                items: null,
                properties: [
                  {
                    name: "code",
                    type: "string",
                    format: null,
                    nullable: false,
                    ref: null,
                    required: true,
                    readOnly: false,
                    deprecated: false,
                    description: "错误码。",
                    enum: [],
                    constraints: emptyConstraints(),
                    cycle: false,
                  },
                ],
              },
              example: { code: "RATE_LIMITED" },
            },
          ],
          headers: [
            {
              name: "X-Request-Id",
              required: true,
              deprecated: false,
              description: "服务端链路追踪 ID（`uuid`）。",
              schema: {
                type: "string",
                format: "uuid",
                nullable: false,
                ref: null,
                items: null,
              },
              example: "01950000-0000-7000-8000-000000000099",
            },
          ],
        },
        {
          status: "204",
          description: "无匹配内容",
          contentTypes: [],
          schema: unknownType(),
        },
      ],
      security: null,
      securityExplicit: false,
    },
    {
      method: "POST",
      path: "/ai/jobs",
      operationId: "createAiJob",
      summary: "创建 AI 任务",
      description: "提交任务载荷，支持 JSON 与表单两种格式。",
      deprecated: false,
      tags: ["ai-jobs"],
      parameters: [],
      requestBody: {
        required: true,
        description: "任务创建参数。",
        contentTypes: ["application/json", "application/x-www-form-urlencoded"],
        schema: {
          type: "object",
          format: null,
          nullable: false,
          ref: "AiJob",
          items: null,
        },
        mediaTypes: [
          {
            contentType: "application/json",
            schema: {
              type: "object",
              format: null,
              nullable: false,
              ref: "AiJob",
              items: null,
            },
            example: {
              status: "queued",
              secretToken: "tok_native_example_001",
              progress: 10.5,
              constVersion: "v3",
            },
          },
          {
            contentType: "application/x-www-form-urlencoded",
            schema: {
              type: "object",
              format: null,
              nullable: false,
              ref: null,
              items: null,
              properties: [
                {
                  name: "target_space_id",
                  type: "string",
                  format: "uuid",
                  nullable: false,
                  ref: "Id",
                  required: true,
                  readOnly: false,
                  deprecated: false,
                  description: "目标空间 ID。",
                  enum: [],
                  constraints: emptyConstraints(),
                  cycle: false,
                },
              ],
            },
            example: {
              target_space_id: "01950000-0000-7000-8000-000000000001",
            },
          },
        ],
      },
      responses: [
        {
          status: "201",
          description: "任务已入队",
          contentTypes: ["application/json"],
          schema: {
            type: "object",
            format: null,
            nullable: false,
            ref: "AiJob",
            items: null,
          },
        },
      ],
      security: null,
      securityExplicit: false,
    },
  ],
  schemas: [
    {
      name: "AiJobStatus",
      type: "string",
      format: null,
      nullable: false,
      description: "AI 任务生命周期状态枚举。",
      deprecated: false,
      required: [],
      properties: [],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
      enum: ["queued", "running", "succeeded", "failed"],
      example: "queued",
    },
    {
      name: "Id",
      type: "string",
      format: "uuid",
      nullable: false,
      description: "全局 UUIDv7 资源主键。",
      deprecated: false,
      required: [],
      properties: [],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
      constraints: {
        ...emptyConstraints(),
        minLength: 36,
        maxLength: 36,
        pattern: "^[0-9a-f-]+$",
      },
    },
    {
      name: "AiJobList",
      type: "array",
      format: null,
      nullable: false,
      description: "任务分页数组容器。",
      deprecated: false,
      required: [],
      properties: [],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
      items: {
        type: "object",
        format: null,
        nullable: false,
        ref: "AiJob",
        items: null,
      },
      constraints: {
        ...emptyConstraints(),
        minItems: 0,
        maxItems: 100,
        uniqueItems: true,
      },
    },
    {
      name: "TagLabels",
      type: "object",
      format: null,
      nullable: false,
      description: "任意标签键值对字典。",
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
        constraints: {
          ...emptyConstraints(),
          minLength: 1,
          maxLength: 64,
        },
      },
    },
    {
      name: "ActionPayload",
      type: "union",
      format: null,
      nullable: false,
      description: "支持引用分支与内联对象分支的联合模型。",
      deprecated: false,
      required: [],
      properties: [],
      allOf: [],
      oneOf: ["AiJob"],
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
          description: "内联轻量载荷。",
          properties: [
            {
              name: "dryRun",
              type: "boolean",
              format: null,
              nullable: false,
              ref: null,
              required: true,
              readOnly: false,
              deprecated: false,
              description: "仅预演。",
              enum: [],
              constraints: emptyConstraints(),
              cycle: false,
            },
          ],
        },
      ],
    },
    {
      name: "AiJobItem",
      type: "object",
      format: null,
      nullable: false,
      description: "任务子项。",
      deprecated: false,
      required: ["name"],
      properties: [
        {
          name: "name",
          type: "string",
          format: null,
          nullable: false,
          ref: null,
          required: true,
          readOnly: false,
          deprecated: false,
          description: "子项名称。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
    },
    {
      name: "AiJob",
      type: "object",
      format: null,
      nullable: false,
      description:
        "AI 任务完整模型，含 **只写凭证**、嵌套数组、内联对象与联合字段。",
      deprecated: false,
      required: ["status"],
      properties: [
        {
          name: "id",
          type: "string",
          format: "uuid",
          nullable: false,
          ref: "Id",
          required: false,
          readOnly: true,
          deprecated: false,
          description: "任务 ID。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
        },
        {
          name: "status",
          type: "string",
          format: null,
          nullable: false,
          ref: "AiJobStatus",
          required: true,
          readOnly: false,
          deprecated: false,
          description: "当前执行状态。",
          enum: ["queued", "running", "succeeded", "failed"],
          constraints: emptyConstraints(),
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
          description: "仅写入回调令牌。",
          enum: [],
          constraints: {
            ...emptyConstraints(),
            minLength: 16,
            maxLength: 128,
          },
          cycle: false,
        },
        {
          name: "progress",
          type: "number",
          format: null,
          nullable: true,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "任务进度百分比。",
          enum: [],
          constraints: {
            ...emptyConstraints(),
            exclusiveMinimum: 0,
            exclusiveMaximum: 100,
            multipleOf: 0.5,
          },
          cycle: false,
        },
        {
          name: "constVersion",
          type: "string",
          format: null,
          nullable: false,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "固定版本标记。",
          enum: [],
          constraints: {
            ...emptyConstraints(),
            const: "v3",
          },
          cycle: false,
        },
        {
          name: "metadata",
          type: "object",
          format: null,
          nullable: false,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "内联追踪元数据。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
          properties: [
            {
              name: "traceId",
              type: "string",
              format: null,
              nullable: false,
              ref: null,
              required: true,
              readOnly: false,
              deprecated: false,
              description: "链路跟踪号。",
              enum: [],
              constraints: emptyConstraints(),
              cycle: false,
            },
          ],
        },
        {
          name: "items",
          type: "array",
          format: null,
          nullable: false,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "子项数组（支持原地展开 `AiJobItem`）。",
          enum: [],
          constraints: {
            ...emptyConstraints(),
            minItems: 1,
            maxItems: 20,
            uniqueItems: true,
          },
          cycle: false,
          items: {
            type: "object",
            format: null,
            nullable: false,
            ref: "AiJobItem",
            items: null,
          },
        },
        {
          name: "target",
          type: "union",
          format: null,
          nullable: false,
          ref: null,
          required: false,
          readOnly: false,
          deprecated: false,
          description: "作用范围联合分支。",
          enum: [],
          constraints: emptyConstraints(),
          cycle: false,
          variantKind: "anyOf",
          variants: [
            {
              type: "string",
              format: null,
              nullable: false,
              ref: null,
              items: null,
              enum: ["all"],
            },
            {
              type: "object",
              format: null,
              nullable: false,
              ref: null,
              items: null,
              properties: [
                {
                  name: "spaceId",
                  type: "string",
                  format: "uuid",
                  nullable: false,
                  ref: "Id",
                  required: true,
                  readOnly: false,
                  deprecated: false,
                  description: "空间 ID。",
                  enum: [],
                  constraints: emptyConstraints(),
                  cycle: false,
                },
              ],
            },
          ],
        },
      ],
      allOf: [],
      oneOf: [],
      anyOf: [],
      cycle: false,
    },
  ],
  securitySchemes: [],
  security: [],
  servers: [{ url: "https://api.example.com/v3", description: "主环境" }],
  unresolvedReferences: [],
};
