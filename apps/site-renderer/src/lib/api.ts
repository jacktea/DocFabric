// Pure reader helpers over one frozen Publication API payload (P6-T006).
// Everything here derives from the payload contract that was computed for the
// exact pinned DefinitionRevision; no helper re-resolves a live Definition,
// queries the network or invents contract facts.
import type {
  ApiContractOperation,
  ApiContractRequestBody,
  ApiContractResponse,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityRequirement,
  ApiContractSecurityScheme,
  ApiContractTypeRef,
  ApiDefinitionContract,
  ApiPayload,
  PublicationApi,
  PublicationManifest,
} from "../types";

export const UNTAGGED = "未分类";

export type CodeLanguage = "curl" | "javascript" | "python" | "go";

export interface CodeSample {
  id: CodeLanguage;
  label: string;
  code: string;
}

export interface ApiOperationGroup {
  tag: string;
  description: string | null;
  operations: ApiContractOperation[];
}

export interface EffectiveSecurity {
  requirements: ApiContractSecurityRequirement[];
  /** operation = explicit declaration (including []); root = inherited. */
  source: "operation" | "root";
}

export interface SchemaUsage {
  request: boolean;
  response: boolean;
}

export function apiEntriesForLocale(
  manifest: PublicationManifest,
  targetLocale: string,
): PublicationApi[] {
  return manifest.apis.filter((entry) => entry.locale.target === targetLocale);
}

/**
 * P6-T005 reserves `<basePath>/<locale>/api` whenever visible APIs exist and
 * emits detail routes as `.../api/<slug>`. The index page is only rendered
 * when every entry for the locale follows that convention; the offline demo
 * keeps its legacy `/en/v1/api-users` route, so it has no invented index.
 */
export function apiIndexRoute(
  manifest: PublicationManifest,
  targetLocale: string,
): string | null {
  const entries = apiEntriesForLocale(manifest, targetLocale);
  if (entries.length === 0) return null;
  const marker = "/api/";
  const first = entries[0].route;
  const position = first.indexOf(marker);
  if (position < 0) return null;
  const candidate = first.slice(0, position + marker.length - 1);
  for (const entry of entries) {
    if (!entry.route.startsWith(`${candidate}/`)) return null;
  }
  return candidate;
}

/** Same Definition in another target locale, or null when not published. */
export function apiAlternative(
  manifest: PublicationManifest,
  api: PublicationApi,
  targetLocale: string,
): PublicationApi | null {
  return (
    manifest.apis.find(
      (entry) =>
        entry.apiDefinitionId === api.apiDefinitionId &&
        entry.locale.target === targetLocale,
    ) ?? null
  );
}

/** Stable in-page anchor; the index keeps duplicate paths distinct. */
export function operationAnchor(
  operation: ApiContractOperation,
  index: number,
): string {
  const slug = operation.path
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `op-${index}-${operation.method.toLowerCase()}-${slug}`;
}

export function operationTag(operation: ApiContractOperation): string {
  return operation.tags[0] ?? UNTAGGED;
}

export function schemaAnchor(name: string): string {
  return "schema-" + name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
}

export function operationGroups(
  contract: ApiDefinitionContract,
  operations: ApiContractOperation[],
): ApiOperationGroup[] {
  const declared = new Map(
    contract.tags.map((tag) => [tag.name, tag.description ?? null]),
  );
  const buckets = new Map<string, ApiContractOperation[]>();
  for (const operation of operations) {
    const tag = operationTag(operation);
    buckets.set(tag, [...(buckets.get(tag) ?? []), operation]);
  }
  const names = [...buckets.keys()].sort((left, right) => {
    if (left === UNTAGGED) return 1;
    if (right === UNTAGGED) return -1;
    const leftIndex = contract.tags.findIndex((tag) => tag.name === left);
    const rightIndex = contract.tags.findIndex((tag) => tag.name === right);
    if (leftIndex >= 0 && rightIndex >= 0) return leftIndex - rightIndex;
    if (leftIndex >= 0) return -1;
    if (rightIndex >= 0) return 1;
    return left.localeCompare(right, "zh-CN");
  });
  return names.map((tag) => ({
    tag,
    description: declared.get(tag) ?? null,
    operations: buckets.get(tag) ?? [],
  }));
}

export function filterOperations(
  operations: ApiContractOperation[],
  query: string,
  tag: string,
): ApiContractOperation[] {
  const text = query.trim().toLowerCase();
  return operations.filter((operation) => {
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

export function schemaByName(
  contract: ApiDefinitionContract,
  name: string | null,
): ApiContractSchema | null {
  if (!name) return null;
  return contract.schemas.find((schema) => schema.name === name) ?? null;
}

// ---------------------------------------------------------------------------
// Types, constraints and security semantics mirror P6-T004's frozen contract.

/** The 3.1 null type is already normalized into nullable by the backend. */
export function typeLabel(
  value: ApiContractTypeRef | ApiContractSchemaProperty,
): string {
  if (value.ref) return value.ref;
  const items = "items" in value ? value.items : null;
  if (items) return `array<${typeLabel(items)}>`;
  return value.type;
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
): Array<{ name: string; scopes: string[] }> {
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

export function securitySchemeFor(
  contract: ApiDefinitionContract,
  name: string,
): ApiContractSecurityScheme | null {
  return (
    contract.securitySchemes.find((scheme) => scheme.name === name) ?? null
  );
}

// ---------------------------------------------------------------------------
// Schema usage and references.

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
  const schema = schemaByName(contract, schemaName);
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

export function schemaForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
): ApiContractSchema | null {
  if (typeRef.ref) return schemaByName(contract, typeRef.ref);
  if (typeRef.items?.ref) return schemaByName(contract, typeRef.items.ref);
  return null;
}

export function requestBodySchema(
  contract: ApiDefinitionContract,
  body: ApiContractRequestBody,
): ApiContractSchema | null {
  return schemaForTypeRef(contract, body.schema);
}

export function responseSchema(
  contract: ApiDefinitionContract,
  response: ApiContractResponse,
): ApiContractSchema | null {
  return schemaForTypeRef(contract, response.schema);
}

// ---------------------------------------------------------------------------
// Deterministic examples. Values are explicit placeholders derived from the
// contract (enum/default/format), never copied from another revision.

const MAX_EXAMPLE_DEPTH = 6;

function sampleString(
  property: ApiContractSchemaProperty | null,
  typeRef: ApiContractTypeRef | null,
): string {
  const enumValue = property?.enum[0] ?? null;
  if (enumValue) return enumValue;
  const fallback = property?.constraints.default ?? null;
  if (fallback !== null) return fallback;
  const format = property?.format ?? typeRef?.format ?? null;
  switch (format) {
    case "date-time":
      return "2026-01-01T00:00:00Z";
    case "date":
      return "2026-01-01";
    case "email":
      return "user@example.com";
    case "uuid":
      return "00000000-0000-4000-8000-000000000000";
    case "uri":
    case "url":
      return "https://example.invalid/resource";
    default:
      return "string";
  }
}

function numericSample(
  property: ApiContractSchemaProperty | null,
  typeRef: ApiContractTypeRef | null,
): number {
  const minimum = property?.constraints.minimum ?? null;
  if (minimum !== null) return minimum;
  const maximum = property?.constraints.maximum ?? null;
  if (maximum !== null) return Math.min(maximum, 0);
  return 0;
}

function propertySample(
  property: ApiContractSchemaProperty,
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
): unknown {
  const typeRef: ApiContractTypeRef = {
    type: property.type,
    format: property.format,
    nullable: property.nullable,
    ref: property.ref,
    items: null,
  };
  return typeRefSample(typeRef, contract, depth, seen, property);
}

function typeRefSample(
  typeRef: ApiContractTypeRef,
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
  property: ApiContractSchemaProperty | null = null,
): unknown {
  if (depth > MAX_EXAMPLE_DEPTH) return null;
  if (typeRef.ref) {
    if (seen.has(typeRef.ref)) return null;
    const schema = schemaByName(contract, typeRef.ref);
    if (!schema) return null;
    return schemaSample(
      schema,
      contract,
      depth + 1,
      new Set(seen).add(typeRef.ref),
    );
  }
  if (typeRef.type === "array") {
    return typeRef.items
      ? [typeRefSample(typeRef.items, contract, depth + 1, seen)]
      : [];
  }
  switch (typeRef.type) {
    case "string":
    case "enum":
      return sampleString(property, typeRef);
    case "integer":
    case "number":
      return numericSample(property, typeRef);
    case "boolean":
      return false;
    case "object":
      return {};
    default:
      return null;
  }
}

function schemaSample(
  schema: ApiContractSchema,
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
): unknown {
  if (depth > MAX_EXAMPLE_DEPTH) return null;
  if (schema.cycle && seen.has(schema.name)) return null;
  const properties = schema.properties.slice(0, 40);
  if (properties.length === 0) {
    if (schema.type === "array") return [];
    return {};
  }
  const value: Record<string, unknown> = {};
  for (const property of properties) {
    if (property.deprecated) continue;
    value[property.name] = propertySample(
      property,
      contract,
      depth + 1,
      new Set(seen).add(schema.name),
    );
  }
  return value;
}

export function requestExample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string | null {
  const body = operation.requestBody;
  if (!body || body.contentTypes.every((type) => type !== "application/json")) {
    return null;
  }
  const schema = schemaForTypeRef(contract, body.schema);
  if (!schema) {
    return JSON.stringify(
      typeRefSample(body.schema, contract, 0, new Set()),
      null,
      2,
    );
  }
  return JSON.stringify(
    schemaSample(schema, contract, 0, new Set([schema.name])),
    null,
    2,
  );
}

export function responseExample(
  contract: ApiDefinitionContract,
  response: ApiContractResponse,
): string | null {
  if (
    response.contentTypes.length === 0 ||
    response.contentTypes.every((type) => type !== "application/json") ||
    response.schema.type === "unknown"
  ) {
    return null;
  }
  const schema = schemaForTypeRef(contract, response.schema);
  if (schema) {
    return JSON.stringify(
      schemaSample(schema, contract, 0, new Set([schema.name])),
      null,
      2,
    );
  }
  return JSON.stringify(
    typeRefSample(response.schema, contract, 0, new Set()),
    null,
    2,
  );
}

export function primaryResponse(
  operation: ApiContractOperation,
): ApiContractResponse | null {
  return (
    operation.responses.find((response) => /^2\d\d$/.test(response.status)) ??
    operation.responses[0] ??
    null
  );
}

export function responseHasBody(response: ApiContractResponse | null): boolean {
  return Boolean(
    response &&
      response.status !== "204" &&
      response.contentTypes.includes("application/json") &&
      response.schema.type !== "unknown",
  );
}

// ---------------------------------------------------------------------------
// Code samples: documentation derived only from the same fixed payload.

function sampleValueForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
): string {
  const sample = typeRefSample(typeRef, contract, 0, new Set());
  if (typeof sample === "string") return sample;
  if (typeof sample === "number") return String(sample);
  if (typeof sample === "boolean") return String(sample);
  return "value";
}

export function operationUrl(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string {
  const server = contract.servers[0]?.url ?? "{BASE_URL}";
  let path = operation.path;
  const query = operation.parameters.filter(
    (parameter) => parameter.in === "query",
  );
  if (query.length > 0) {
    path +=
      "?" +
      query
        .map(
          (parameter) =>
            `${encodeURIComponent(parameter.name)}=${encodeURIComponent(sampleValueForTypeRef(contract, parameter.schema))}`,
        )
        .join("&");
  }
  return `${server.replace(/\/$/, "")}${path}`;
}

interface CodeHeaders {
  headers: Array<{ name: string; value: string }>;
  cookies: Array<{ name: string; value: string }>;
  notes: string[];
}

function securityHeaders(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): CodeHeaders {
  const effective = effectiveSecurity(operation, contract.security);
  const result: CodeHeaders = { headers: [], cookies: [], notes: [] };
  if (effective.requirements.length === 0) {
    result.notes.push("该操作按固定契约不需要认证。");
    return result;
  }
  const requirement = effective.requirements[0];
  result.notes.push(
    effective.requirements.length > 1
      ? "契约声明了多组 OR 安全要求；示例采用第 1 组。"
      : `示例采用契约声明的安全要求：${requirementLabel(requirement)}。`,
  );
  if (requirementIsAnonymous(requirement)) {
    result.notes.push("该组 requirement 为空对象，表示匿名访问。");
    return result;
  }
  for (const { name, scopes } of requirementSchemes(requirement)) {
    const scheme = securitySchemeFor(contract, name);
    const scopeNote = scopes.length ? `（scope：${scopes.join(", ")}）` : "";
    if (!scheme) {
      result.notes.push(
        `安全方案 ${name}${scopeNote} 未在 components.securitySchemes 中声明，示例不生成凭据。`,
      );
      continue;
    }
    if (scheme.type === "http" && scheme.scheme === "bearer") {
      result.headers.push({
        name: "Authorization",
        value: "Bearer <TOKEN>",
      });
      result.notes.push(`<TOKEN> 按 ${name} 方案凭据流程获取。`);
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "header") {
      result.headers.push({
        name: scheme.paramName ?? name,
        value: "<API_KEY>",
      });
      result.notes.push(`<API_KEY> 按 ${name} 方案凭据流程获取。`);
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "cookie") {
      result.cookies.push({
        name: scheme.paramName ?? name,
        value: "<API_KEY>",
      });
      result.notes.push(`<API_KEY> 按 ${name} 方案凭据流程获取。`);
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "query") {
      result.notes.push(
        `安全方案 ${name} 以查询参数 ${scheme.paramName ?? name} 传递，示例未伪造凭据。`,
      );
      continue;
    }
    if (scheme.type === "oauth2" || scheme.type === "openIdConnect") {
      result.headers.push({
        name: "Authorization",
        value: "Bearer <TOKEN>",
      });
      result.notes.push(
        `${name}${scopeNote} 使用 Bearer <TOKEN> 占位；令牌由企业凭据流程获取。`,
      );
      continue;
    }
    result.notes.push(
      `安全方案 ${name}${scopeNote} 为 ${schemeTypeLabel(scheme.type)}，示例不生成令牌或证书。`,
    );
  }
  return result;
}

function headerParameters(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): Array<{ name: string; value: string }> {
  return operation.parameters
    .filter((parameter) => parameter.in === "header")
    .map((parameter) => ({
      name: parameter.name,
      value: sampleValueForTypeRef(contract, parameter.schema),
    }));
}

function contentType(operation: ApiContractOperation): string | null {
  return operation.requestBody?.contentTypes.includes("application/json")
    ? "application/json"
    : null;
}

function codeString(value: string): string {
  return JSON.stringify(value);
}

/** Python literal rendering of a JSON example (true/false/null are not Python). */
function pythonLiteral(json: string, spaces: number): string {
  const value = JSON.parse(json) as unknown;
  const render = (node: unknown, depth: number): string => {
    if (node === null) return "None";
    if (typeof node === "boolean") return node ? "True" : "False";
    if (typeof node === "number") return String(node);
    if (typeof node === "string") return codeString(node);
    if (Array.isArray(node)) {
      if (node.length === 0) return "[]";
      const pad = " ".repeat(spaces * (depth + 1));
      const inner = node
        .map((entry) => `${pad}${render(entry, depth + 1)},`)
        .join("\n");
      return `[\n${inner}\n${" ".repeat(spaces * depth)}]`;
    }
    const entries = Object.entries(node as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const pad = " ".repeat(spaces * (depth + 1));
    const inner = entries
      .map(
        ([key, entry]) =>
          `${pad}${codeString(key)}: ${render(entry, depth + 1)},`,
      )
      .join("\n");
    return `{\n${inner}\n${" ".repeat(spaces * depth)}}`;
  };
  return render(value, 0);
}

function curlSample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string {
  const url = operationUrl(contract, operation);
  const security = securityHeaders(contract, operation);
  const headers = [
    ...headerParameters(contract, operation),
    ...security.headers,
  ];
  const type = contentType(operation);
  if (type) headers.unshift({ name: "Content-Type", value: type });
  if (security.cookies.length > 0) {
    headers.push({
      name: "Cookie",
      value: security.cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    });
  }
  const body = requestExample(contract, operation);
  const lines = [
    `curl --request ${operation.method} \\`,
    `  --url ${codeString(url)} \\`,
  ];
  headers.forEach((header, index) => {
    const suffix = index < headers.length - 1 || body ? " \\" : "";
    lines.push(
      `  --header ${codeString(`${header.name}: ${header.value}`)}${suffix}`,
    );
  });
  if (body) {
    // Single-quoted shell literal keeps the pretty JSON body intact; none of
    // the contract-derived sample values contains a single quote.
    lines.push(`  --data '${body.replace(/'/g, "'\\''")}'`);
  } else if (lines[lines.length - 1].endsWith(" \\")) {
    lines[lines.length - 1] = lines[lines.length - 1].slice(0, -2);
  }
  return lines.join("\n");
}

function javascriptSample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string {
  const url = operationUrl(contract, operation);
  const security = securityHeaders(contract, operation);
  const headers = [
    ...headerParameters(contract, operation),
    ...security.headers,
  ];
  const type = contentType(operation);
  if (type) headers.unshift({ name: "Content-Type", value: type });
  const body = requestExample(contract, operation);
  const headerLines =
    headers.length === 0
      ? null
      : [
          "  headers: {",
          ...headers.map(
            (header) =>
              `    ${codeString(header.name)}: ${codeString(header.value)},`,
          ),
          "  },",
        ];
  const lines = [
    `const response = await fetch(${codeString(url)}, {`,
    `  method: ${codeString(operation.method)},`,
    ...(headerLines ?? []),
    ...(body ? [`  body: JSON.stringify(${body}),`] : []),
    "});",
    "console.log(response.status);",
  ];
  const response = primaryResponse(operation);
  if (responseHasBody(response)) {
    lines.push("const data = await response.json();", "console.log(data);");
  }
  return lines.join("\n");
}

function pythonSample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string {
  const url = operationUrl(contract, operation);
  const security = securityHeaders(contract, operation);
  const headers = [
    ...headerParameters(contract, operation),
    ...security.headers,
  ];
  const type = contentType(operation);
  if (type) headers.unshift({ name: "Content-Type", value: type });
  if (security.cookies.length > 0) {
    headers.push({
      name: "Cookie",
      value: security.cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    });
  }
  const body = requestExample(contract, operation);
  const method = operation.method.toLowerCase();
  const lines = ["import requests", "", `response = requests.${method}(`];
  lines.push(`    ${codeString(url)},`);
  if (headers.length > 0) {
    lines.push("    headers={");
    headers.forEach((header) => {
      lines.push(
        `        ${codeString(header.name)}: ${codeString(header.value)},`,
      );
    });
    lines.push("    },");
  }
  if (body) {
    lines.push(
      "    json=" + pythonLiteral(body, 4).replace(/\n/g, "\n    ") + ",",
    );
  }
  lines.push(")", "print(response.status_code)");
  const response = primaryResponse(operation);
  if (responseHasBody(response)) {
    lines.push("print(response.json())");
  }
  return lines.join("\n");
}

function goSample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string {
  const url = operationUrl(contract, operation);
  const security = securityHeaders(contract, operation);
  const headers = [
    ...headerParameters(contract, operation),
    ...security.headers,
  ];
  const type = contentType(operation);
  if (type) headers.unshift({ name: "Content-Type", value: type });
  if (security.cookies.length > 0) {
    headers.push({
      name: "Cookie",
      value: security.cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    });
  }
  const body = requestExample(contract, operation);
  const imports = ["fmt", "net/http"];
  const lines: string[] = [];
  if (body) imports.push("bytes");
  imports.sort();
  lines.push("package main", "", "import (");
  imports.forEach((name) => lines.push(`\t${codeString(name)}`));
  lines.push(")", "", "func main() {");
  if (body) {
    lines.push("\tbody := []byte(" + codeString(body) + ")");
    lines.push(
      `\treq, err := http.NewRequest(${codeString(operation.method)}, ${codeString(url)}, bytes.NewReader(body))`,
    );
  } else {
    lines.push(
      `\treq, err := http.NewRequest(${codeString(operation.method)}, ${codeString(url)}, nil)`,
    );
  }
  lines.push("\tif err != nil {", "\t\tpanic(err)", "\t}");
  for (const header of headers) {
    lines.push(
      `\treq.Header.Set(${codeString(header.name)}, ${codeString(header.value)})`,
    );
  }
  lines.push(
    "\tresp, err := http.DefaultClient.Do(req)",
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    "\tdefer resp.Body.Close()",
    "\tfmt.Println(resp.Status)",
    "}",
  );
  return lines.join("\n");
}

export function codeSamples(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): CodeSample[] {
  return [
    { id: "curl", label: "cURL", code: curlSample(contract, operation) },
    {
      id: "javascript",
      label: "JavaScript (Fetch)",
      code: javascriptSample(contract, operation),
    },
    {
      id: "python",
      label: "Python (Requests)",
      code: pythonSample(contract, operation),
    },
    { id: "go", label: "Go", code: goSample(contract, operation) },
  ];
}

/** Honest notes shown next to code samples; no contract-external promises. */
export function codeSampleNotes(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string[] {
  const notes: string[] = [];
  notes.push("示例由当前发布固定的 API 契约生成，不保证可直接运行。");
  if (contract.servers.length === 0) {
    notes.push("契约未声明 servers，示例使用 {BASE_URL} 占位。");
  }
  notes.push(...securityHeaders(contract, operation).notes);
  return notes;
}

// ---------------------------------------------------------------------------
// Catalog helpers.

export function validationStateLabel(
  state: ApiPayload["validationState"],
): string {
  return state === "valid" ? "校验通过" : "含告警";
}

export function responseStatusLabel(status: string): string {
  const numeric = Number(status);
  if (!Number.isInteger(numeric)) return status;
  if (numeric < 200) return `${status} 信息`;
  if (numeric < 300) return `${status} 成功`;
  if (numeric < 400) return `${status} 重定向`;
  if (numeric < 500) return `${status} 客户端错误`;
  return `${status} 服务端错误`;
}
