import {
  DEFAULT_ZH_CONSTRAINT_FORMATTER,
  buildCoreSampleCandidates,
  buildSampleValueForSchema as buildCoreSampleValueForSchema,
  buildSampleValueForTypeRef as buildCoreSampleValueForTypeRef,
  buildSchemaFieldTree as buildCoreSchemaFieldTree,
  buildTypeRefFieldTree as buildCoreTypeRefFieldTree,
  filterContractOperations,
  formatConstraintLabels,
  formatExampleJson,
  type SampleGenerationOptions,
} from "@docfabric/api-contract-model";
import type {
  ApiContractNamedExample,
  ApiContractOperation,
  ApiContractSchema,
  ApiContractSecurityRequirement,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";

export {
  effectiveSecurity,
  formatExampleJson,
  formatTypeSignature,
  isNonObjectSchema,
  parameterEnumValues,
  parameterExampleText,
  preferredMediaIndex,
  referencingOperations,
  requirementIsAnonymous,
  requirementSchemes,
  resolveMediaTypes,
  schemaByName,
  schemaForTypeRef,
  schemaReferences,
  schemaToTypeRef,
  schemaUsage,
  typeLabel,
  typeRefSchemaName,
  type EffectiveSecurity,
  type SchemaFieldNode,
  type SchemaFieldVariant,
  type SchemaUsage,
  type TypeLike,
} from "@docfabric/api-contract-model";

import {
  effectiveSecurity,
  formatTypeSignature,
  requirementIsAnonymous,
  requirementSchemes,
  typeLabel,
} from "@docfabric/api-contract-model";

export type ContractTab = "operations" | "schemas" | "security";

export type SchemaCategory = "all" | "entity" | "request" | "response";

export const UNTAGGED = "未分类";

export interface OperationGroup {
  tag: string;
  operations: ApiContractOperation[];
}

export const SECURITY_RULES: string[] = [
  "root security 的多个 requirement 之间是 OR：满足任意一组即可。",
  "同一 requirement 内的多个 scheme 是 AND：需要同时满足。",
  "security: [] 表示操作显式关闭鉴权，覆盖 root；操作缺省 security 才继承 root。",
  "requirement 为空对象 {} 表示匿名可访问。",
  "本页只按原文解释契约语义，不推断服务端实际鉴权实现。",
];

const ADMIN_SAMPLE_OPTIONS: SampleGenerationOptions = {
  maxDepth: 5,
  skipDeprecatedProperties: false,
  defaultNumber: 1,
  clampToMaximum: false,
  defaultBoolean: true,
  ignoreEmptyStringDefault: true,
  cycleFallback: "empty-or-null",
};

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
  return filterContractOperations(contract.operations, query, tag);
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

/** 提取全部 OpenAPI / JSON Schema 校验约束标签（兼容缺省可选字段）。 */
export function constraintLabels(
  source: Parameters<typeof formatConstraintLabels>[0],
): string[] {
  return formatConstraintLabels(source, DEFAULT_ZH_CONSTRAINT_FORMATTER);
}

import { schemaUsage } from "@docfabric/api-contract-model";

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
      schema.format ?? "",
      schema.description ?? "",
      ...(schema.enum ?? []),
      schema.items?.ref ?? "",
      schema.additionalProperties?.ref ?? "",
      ...schema.properties.map((property) => property.name),
    ]
      .join("\n")
      .toLowerCase()
      .includes(text);
  });
}

export function schemaSummaryMeta(schema: ApiContractSchema): string {
  const enumCount = schema.enum?.length ?? 0;
  if (enumCount > 0) {
    return `${formatTypeSignature(schema)} · ${enumCount} 个枚举值`;
  }
  if (schema.items) {
    return `${typeLabel(schema)} · 数组模型`;
  }
  if (schema.additionalProperties && schema.properties.length === 0) {
    return `${typeLabel(schema)} · 字典模型`;
  }
  const variantCount =
    schema.variants?.length ||
    schema.oneOf.length ||
    schema.anyOf.length ||
    (schema.properties.length === 0 ? schema.allOf.length : 0);
  if (variantCount > 0 && schema.properties.length === 0) {
    return `${schema.variantKind ?? (schema.oneOf.length > 0 ? "oneOf" : schema.anyOf.length > 0 ? "anyOf" : "union")} · ${variantCount} 个分支`;
  }
  if (schema.properties.length > 0) {
    return `${schema.type} · ${schema.properties.length} 个属性`;
  }
  if (schema.type !== "object") {
    return `${formatTypeSignature(schema)} · 类型别名`;
  }
  return "object · 空对象";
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

export function buildSchemaFieldTree(
  contract: ApiDefinitionContract,
  schemaName: string,
  maxDepth = 5,
) {
  return buildCoreSchemaFieldTree(contract, schemaName, {
    maxDepth,
    constraintFormatter: DEFAULT_ZH_CONSTRAINT_FORMATTER,
    inheritRefMetadata: false,
    variantItemArraySuffix: "",
  });
}

/** 为任意 TypeRef（命名引用、内联对象、数组元素、字典值）构建字段树。 */
export function buildTypeRefFieldTree(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  maxDepth = 5,
) {
  return buildCoreTypeRefFieldTree(contract, typeRef, {
    maxDepth,
    constraintFormatter: DEFAULT_ZH_CONSTRAINT_FORMATTER,
    inheritRefMetadata: false,
    variantItemArraySuffix: "",
  });
}

export function buildSampleValueForSchema(
  contract: ApiDefinitionContract,
  schemaName: string,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  return buildCoreSampleValueForSchema(
    contract,
    schemaName,
    visited,
    depth,
    ADMIN_SAMPLE_OPTIONS,
  );
}

export function buildSampleValueForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  return buildCoreSampleValueForTypeRef(
    contract,
    typeRef,
    visited,
    depth,
    ADMIN_SAMPLE_OPTIONS,
  );
}

export function buildSampleJsonText(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  overrideExample?: unknown,
): string | null {
  if (overrideExample !== undefined) {
    return formatExampleJson(overrideExample);
  }
  const sample = buildSampleValueForTypeRef(contract, typeRef);
  if (sample === null && typeRef.example === undefined) return null;
  return formatExampleJson(sample);
}

export interface SampleCandidate {
  id: string;
  label: string;
  summary: string | null;
  description: string | null;
  isNative: boolean;
  value: unknown;
  jsonText: string;
}

export function buildSampleCandidates(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: {
    mediaExample?: unknown;
    mediaExamples?: ApiContractNamedExample[];
    fallbackExample?: unknown;
  },
): SampleCandidate[] {
  return buildCoreSampleCandidates(contract, typeRef, {
    mediaExample: options?.mediaExample,
    mediaExamples: options?.mediaExamples,
    fallbackExample: options?.fallbackExample,
    allowGenerated: true,
    generation: ADMIN_SAMPLE_OPTIONS,
  }).map((entry) => ({
    id: entry.id,
    label: entry.label,
    summary: entry.summary,
    description: entry.description,
    isNative: entry.sourceKind !== "generated",
    value: entry.value,
    jsonText: formatExampleJson(entry.value),
  }));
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
