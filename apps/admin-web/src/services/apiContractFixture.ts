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
          },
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
