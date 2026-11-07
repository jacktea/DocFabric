import type {
  ApiContractOperation,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityRequirement,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";

export type ContractTab = "operations" | "schemas" | "security";

export type SchemaCategory = "all" | "entity" | "request" | "response";

export const UNTAGGED = "未分类";

export interface OperationGroup {
  tag: string;
  operations: ApiContractOperation[];
}

export interface EffectiveSecurity {
  requirements: ApiContractSecurityRequirement[];
  /** operation = 操作显式声明（含显式 []），root = 操作缺省继承根级。 */
  source: "operation" | "root";
}

export interface SchemaUsage {
  request: boolean;
  response: boolean;
}

export const SECURITY_RULES: string[] = [
  "root security 的多个 requirement 之间是 OR：满足任意一组即可。",
  "同一 requirement 内的多个 scheme 是 AND：需要同时满足。",
  "security: [] 表示操作显式关闭鉴权，覆盖 root；操作缺省 security 才继承 root。",
  "requirement 为空对象 {} 表示匿名可访问。",
  "本页只按原文解释契约语义，不推断服务端实际鉴权实现。",
];

export function operationKey(operation: ApiContractOperation): string {
  return `${operation.method} ${operation.path}`;
}

export function operationTag(operation: ApiContractOperation): string {
  return operation.tags[0] ?? UNTAGGED;
}

export function filterOperations(
  contract: ApiDefinitionContract,
  query: string,
  tag: string,
): ApiContractOperation[] {
  const text = query.trim().toLowerCase();
  return contract.operations.filter((operation) => {
    if (tag && !operation.tags.includes(tag)) return false;
    if (!text) return true;
    return [
      operation.method,
      operation.path,
      operation.operationId ?? "",
      operation.summary ?? "",
      operation.description ?? "",
      ...operation.tags,
    ]
      .join("\n")
      .toLowerCase()
      .includes(text);
  });
}

export function operationGroups(
  operations: ApiContractOperation[],
): OperationGroup[] {
  const groups = new Map<string, ApiContractOperation[]>();
  for (const operation of operations) {
    const tag = operationTag(operation);
    const bucket = groups.get(tag) ?? [];
    bucket.push(operation);
    groups.set(tag, bucket);
  }
  return [...groups.entries()]
    .map(([tag, bucket]) => ({ tag, operations: bucket }))
    .sort((left, right) => {
      if (left.tag === UNTAGGED) return 1;
      if (right.tag === UNTAGGED) return -1;
      return left.tag.localeCompare(right.tag, "zh-CN");
    });
}

/**
 * 读取模型/属性的显示类型。3.1 的 null 已由后端归一化为 nullable，
 * 类型字符串里永远不出现 "null"。
 */
export function typeLabel(
  value: ApiContractTypeRef | ApiContractSchemaProperty,
): string {
  if (value.ref) return value.ref;
  const items = "items" in value ? value.items : null;
  if (items) return `array<${typeLabel(items)}>`;
  return value.type;
}

export function effectiveSecurity(
  operation: ApiContractOperation,
  rootSecurity: ApiContractSecurityRequirement[],
): EffectiveSecurity {
  if (operation.security !== null) {
    return { requirements: operation.security, source: "operation" };
  }
  return { requirements: rootSecurity, source: "root" };
}

export function requirementSchemes(
  requirement: ApiContractSecurityRequirement,
): { name: string; scopes: string[] }[] {
  return Object.entries(requirement)
    .map(([name, scopes]) => ({ name, scopes }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function requirementIsAnonymous(
  requirement: ApiContractSecurityRequirement,
): boolean {
  return Object.keys(requirement).length === 0;
}

export function requirementLabel(
  requirement: ApiContractSecurityRequirement,
): string {
  if (requirementIsAnonymous(requirement)) return "匿名（空 requirement）";
  return requirementSchemes(requirement)
    .map(({ name, scopes }) =>
      scopes.length === 0 ? name : `${name}（${scopes.join(", ")}）`,
    )
    .join(" 且 ");
}

export function securityLabel(
  operation: ApiContractOperation,
  rootSecurity: ApiContractSecurityRequirement[],
): string {
  const effective = effectiveSecurity(operation, rootSecurity);
  if (effective.source === "operation") {
    if (effective.requirements.length === 0) {
      return "显式关闭（security: []）";
    }
    return `显式：${effective.requirements.map(requirementLabel).join(" 或 ")}`;
  }
  if (effective.requirements.length === 0) {
    return "未声明（匿名）";
  }
  return `继承根级：${effective.requirements.map(requirementLabel).join(" 或 ")}`;
}

export function constraintLabels(
  property: ApiContractSchemaProperty,
): string[] {
  const labels: string[] = [];
  const constraints = property.constraints;
  if (constraints.minLength !== null)
    labels.push(`最短 ${constraints.minLength}`);
  if (constraints.maxLength !== null)
    labels.push(`最长 ${constraints.maxLength}`);
  if (constraints.minimum !== null) labels.push(`最小 ${constraints.minimum}`);
  if (constraints.maximum !== null) labels.push(`最大 ${constraints.maximum}`);
  if (constraints.pattern) labels.push(`模式 ${constraints.pattern}`);
  if (constraints.default !== null) labels.push(`默认 ${constraints.default}`);
  return labels;
}

function collectTypeRefs(
  schema: ApiContractTypeRef | null,
  sink: Set<string>,
): void {
  if (!schema) return;
  if (schema.ref) sink.add(schema.ref);
  collectTypeRefs(schema.items, sink);
}

function operationReferences(
  operation: ApiContractOperation,
  sink: Set<string>,
): void {
  for (const parameter of operation.parameters) {
    collectTypeRefs(parameter.schema, sink);
  }
  collectTypeRefs(operation.requestBody?.schema ?? null, sink);
  for (const response of operation.responses) {
    collectTypeRefs(response.schema, sink);
  }
}

export function schemaUsage(
  contract: ApiDefinitionContract,
): Map<string, SchemaUsage> {
  const usage = new Map<string, SchemaUsage>();
  const mark = (refs: Set<string>, side: keyof SchemaUsage) => {
    for (const ref of refs) {
      const entry = usage.get(ref) ?? { request: false, response: false };
      entry[side] = true;
      usage.set(ref, entry);
    }
  };
  for (const operation of contract.operations) {
    const requestRefs = new Set<string>();
    for (const parameter of operation.parameters) {
      collectTypeRefs(parameter.schema, requestRefs);
    }
    collectTypeRefs(operation.requestBody?.schema ?? null, requestRefs);
    mark(requestRefs, "request");
    const responseRefs = new Set<string>();
    for (const response of operation.responses) {
      collectTypeRefs(response.schema, responseRefs);
    }
    mark(responseRefs, "response");
  }
  return usage;
}

export function referencingOperations(
  contract: ApiDefinitionContract,
  schemaName: string,
): ApiContractOperation[] {
  return contract.operations.filter((operation) => {
    const refs = new Set<string>();
    operationReferences(operation, refs);
    return refs.has(schemaName);
  });
}

function schemaOutboundRefs(schema: ApiContractSchema): string[] {
  const refs = new Set<string>();
  for (const property of schema.properties) {
    if (property.ref) refs.add(property.ref);
  }
  for (const ref of [...schema.allOf, ...schema.oneOf, ...schema.anyOf]) {
    refs.add(ref);
  }
  return [...refs].sort((left, right) => left.localeCompare(right));
}

export function schemaReferences(
  contract: ApiDefinitionContract,
  schemaName: string,
): { inbound: string[]; outbound: string[] } {
  const schema = contract.schemas.find((entry) => entry.name === schemaName);
  const outbound = schema ? schemaOutboundRefs(schema) : [];
  const inbound = contract.schemas
    .filter(
      (entry) =>
        entry.name !== schemaName &&
        schemaOutboundRefs(entry).includes(schemaName),
    )
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  return { inbound, outbound };
}

export function filterSchemas(
  contract: ApiDefinitionContract,
  query: string,
  category: SchemaCategory,
): ApiContractSchema[] {
  const text = query.trim().toLowerCase();
  const usage = schemaUsage(contract);
  return contract.schemas.filter((schema) => {
    if (category !== "all") {
      const entry = usage.get(schema.name);
      if (!entry) return false;
      if (category === "entity" && !(entry.request && entry.response))
        return false;
      if (category === "request" && !(entry.request && !entry.response))
        return false;
      if (category === "response" && !(entry.response && !entry.request))
        return false;
    }
    if (!text) return true;
    return [
      schema.name,
      schema.type,
      schema.description ?? "",
      ...schema.properties.map((property) => property.name),
    ]
      .join("\n")
      .toLowerCase()
      .includes(text);
  });
}

export function schemeTypeLabel(type: string): string {
  switch (type) {
    case "http":
      return "HTTP";
    case "apiKey":
      return "API Key";
    case "oauth2":
      return "OAuth 2.0";
    case "openIdConnect":
      return "OpenID Connect";
    case "mutualTLS":
      return "Mutual TLS";
    default:
      return "未识别类型";
  }
}
