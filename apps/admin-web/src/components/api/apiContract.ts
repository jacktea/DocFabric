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

export function schemaByName(
  contract: ApiDefinitionContract,
  name: string,
): ApiContractSchema | null {
  return contract.schemas.find((schema) => schema.name === name) ?? null;
}

export function schemaForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
): ApiContractSchema | null {
  if (typeRef.ref) return schemaByName(contract, typeRef.ref);
  if (typeRef.items?.ref) return schemaByName(contract, typeRef.items.ref);
  return null;
}

export function typeRefSchemaName(typeRef: ApiContractTypeRef): string | null {
  if (typeRef.ref) return typeRef.ref;
  if (typeRef.items?.ref) return typeRef.items.ref;
  return null;
}

export interface SchemaFieldNode {
  key: string;
  name: string;
  type: string;
  format: string | null;
  nullable: boolean;
  required: boolean;
  readOnly: boolean;
  deprecated: boolean;
  description: string | null;
  enumValues: string[];
  constraints: string[];
  ref: string | null;
  cycleFolded: boolean;
  children: SchemaFieldNode[];
  unionRefs: { kind: "oneOf" | "anyOf"; refs: string[] }[];
}

function resolveSchemaProperties(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  visited: Set<string>,
): ApiContractSchemaProperty[] {
  const merged = new Map<string, ApiContractSchemaProperty>();
  for (const baseName of schema.allOf) {
    if (visited.has(baseName)) continue;
    const base = schemaByName(contract, baseName);
    if (!base) continue;
    const nextVisited = new Set(visited);
    nextVisited.add(baseName);
    for (const prop of resolveSchemaProperties(contract, base, nextVisited)) {
      merged.set(prop.name, prop);
    }
  }
  for (const prop of schema.properties) {
    merged.set(prop.name, prop);
  }
  return [...merged.values()];
}

export function buildSchemaFieldTree(
  contract: ApiDefinitionContract,
  schemaName: string,
  maxDepth = 5,
): SchemaFieldNode[] {
  const walk = (
    name: string,
    prefix: string,
    depth: number,
    ancestors: Set<string>,
  ): SchemaFieldNode[] => {
    const schema = schemaByName(contract, name);
    if (!schema) return [];
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(name);
    const props = resolveSchemaProperties(contract, schema, nextAncestors);
    return props.map((property) => {
      const childRef = property.ref;
      const isCycle = Boolean(
        property.cycle || (childRef && nextAncestors.has(childRef)),
      );
      const childSchema =
        childRef && !isCycle && depth < maxDepth
          ? schemaByName(contract, childRef)
          : null;
      const unionRefs: { kind: "oneOf" | "anyOf"; refs: string[] }[] = [];
      if (childSchema) {
        if (childSchema.oneOf.length > 0) {
          unionRefs.push({ kind: "oneOf", refs: childSchema.oneOf });
        }
        if (childSchema.anyOf.length > 0) {
          unionRefs.push({ kind: "anyOf", refs: childSchema.anyOf });
        }
      }
      const key = `${prefix}.${property.name}`;
      return {
        key,
        name: property.name,
        type: typeLabel(property),
        format: property.format,
        nullable: property.nullable,
        required: property.required,
        readOnly: property.readOnly,
        deprecated: property.deprecated,
        description: property.description,
        enumValues: property.enum,
        constraints: constraintLabels(property),
        ref: childRef,
        cycleFolded: isCycle,
        children:
          childRef && !isCycle && depth < maxDepth
            ? walk(childRef, key, depth + 1, nextAncestors)
            : [],
        unionRefs,
      };
    });
  };
  return walk(schemaName, schemaName, 0, new Set<string>());
}

const MAX_SAMPLE_DEPTH = 5;

function sampleScalar(
  type: string,
  format: string | null,
  enumValues: string[],
  defaultVal: string | null,
  minimum: number | null,
): unknown {
  if (defaultVal !== null && defaultVal !== "") {
    if (type === "integer" || type === "number") {
      const n = Number(defaultVal);
      if (!Number.isNaN(n)) return n;
    }
    if (type === "boolean") return defaultVal === "true";
    return defaultVal;
  }
  if (enumValues.length > 0) {
    const first = enumValues[0];
    if (type === "integer" || type === "number") {
      const n = Number(first);
      if (!Number.isNaN(n)) return n;
    }
    if (type === "boolean") return first === "true";
    return first;
  }
  if (type === "integer") {
    return minimum !== null ? Math.ceil(minimum) : 1;
  }
  if (type === "number") {
    return minimum !== null ? minimum : 1.0;
  }
  if (type === "boolean") {
    return true;
  }
  if (type === "object") {
    return {};
  }
  if (type === "array") {
    return [];
  }
  switch (format) {
    case "date-time":
      return "2026-12-14T00:00:00Z";
    case "date":
      return "2026-12-14";
    case "email":
      return "user@example.com";
    case "uuid":
      return "01950000-0000-7000-8000-000000000001";
    case "uri":
    case "url":
      return "https://api.example.com";
    default:
      return "string";
  }
}

export function buildSampleValueForSchema(
  contract: ApiDefinitionContract,
  schemaName: string,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (visited.has(schemaName) || depth >= MAX_SAMPLE_DEPTH) {
    return {};
  }
  const schema = schemaByName(contract, schemaName);
  if (!schema) return {};
  const nextVisited = new Set(visited);
  nextVisited.add(schemaName);

  if (schema.oneOf.length > 0) {
    return buildSampleValueForSchema(
      contract,
      schema.oneOf[0],
      nextVisited,
      depth + 1,
    );
  }
  if (schema.anyOf.length > 0) {
    return buildSampleValueForSchema(
      contract,
      schema.anyOf[0],
      nextVisited,
      depth + 1,
    );
  }

  const props = resolveSchemaProperties(contract, schema, nextVisited);
  if (props.length === 0) {
    if (schema.type === "array") return [];
    return sampleScalar(schema.type, schema.format, [], null, null);
  }
  const out: Record<string, unknown> = {};
  for (const prop of props) {
    if (prop.ref) {
      if (prop.cycle || nextVisited.has(prop.ref)) {
        out[prop.name] = prop.nullable ? null : {};
      } else {
        out[prop.name] = buildSampleValueForSchema(
          contract,
          prop.ref,
          nextVisited,
          depth + 1,
        );
      }
    } else if (prop.type === "array") {
      out[prop.name] = [];
    } else {
      out[prop.name] = sampleScalar(
        prop.type,
        prop.format,
        prop.enum,
        prop.constraints.default,
        prop.constraints.minimum,
      );
    }
  }
  return out;
}

export function buildSampleValueForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (depth >= MAX_SAMPLE_DEPTH) return null;
  if (typeRef.ref) {
    return buildSampleValueForSchema(contract, typeRef.ref, visited, depth);
  }
  if (typeRef.items) {
    const itemValue = buildSampleValueForTypeRef(
      contract,
      typeRef.items,
      visited,
      depth + 1,
    );
    return itemValue === null ? [] : [itemValue];
  }
  if (typeRef.type === "array") return [];
  if (typeRef.type === "unknown") return null;
  return sampleScalar(typeRef.type, typeRef.format, [], null, null);
}

export function buildSampleJsonText(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
): string | null {
  const sample = buildSampleValueForTypeRef(contract, typeRef);
  if (sample === null) return null;
  return JSON.stringify(sample, null, 2);
}

export function buildTryItUrl(
  baseUrl: string,
  pathTemplate: string,
  pathParams: Record<string, string>,
  queryParams: Record<string, string>,
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const resolvedPath = pathTemplate.replace(
    /\{([^}]+)\}/g,
    (_full, rawName: string) => {
      const value = (pathParams[rawName] ?? "").trim();
      return value ? encodeURIComponent(value) : `{${rawName}}`;
    },
  );
  const pathPart = resolvedPath.startsWith("/")
    ? resolvedPath
    : `/${resolvedPath}`;
  const fullBase = cleanBase ? `${cleanBase}${pathPart}` : pathPart;
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(queryParams)) {
    if (val !== "") search.set(key, val);
  }
  const qs = search.toString();
  return qs ? `${fullBase}?${qs}` : fullBase;
}

export function buildCurlCommand(
  method: string,
  url: string,
  headers: { name: string; value: string }[],
  body: string,
): string {
  const parts: string[] = [`curl -X ${method} '${url.replace(/'/g, "'\\''")}'`];
  for (const h of headers) {
    if (!h.name.trim()) continue;
    parts.push(
      `  -H '${h.name.trim().replace(/'/g, "'\\''")}: ${h.value.replace(/'/g, "'\\''")}'`,
    );
  }
  if (body.trim() && method !== "GET" && method !== "HEAD") {
    parts.push(`  -d '${body.replace(/'/g, "'\\''")}'`);
  }
  return parts.join(" \\\n");
}
