// Pure reader helpers over one frozen Publication API payload (P6-T006).
// Everything here derives from the payload contract that was computed for the
// exact pinned DefinitionRevision; no helper re-resolves a live Definition,
// queries the network or invents contract facts.
import { readerMessages } from "./readerI18n.ts";
import { manifestIndexFor } from "./manifestIndex.ts";
import type {
  ApiContractConstraints,
  ApiContractMediaType,
  ApiContractNamedExample,
  ApiContractOperation,
  ApiContractParameter,
  ApiContractRequestBody,
  ApiContractResponse,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityRequirement,
  ApiContractSecurityScheme,
  ApiContractTypeRef,
  ApiContractVariantKind,
  ApiDefinitionContract,
  ApiPayload,
  PublicationApi,
  PublicationManifest,
} from "../types";

/** Group name of operations without any tag (resolved per shell Locale). */
export function untaggedLabel(locale?: string | null): string {
  return readerMessages(locale).api.untagged;
}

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

export type TypeLike =
  ApiContractTypeRef | ApiContractSchemaProperty | ApiContractSchema;

export function apiEntriesForLocale(
  manifest: PublicationManifest,
  targetLocale: string,
): PublicationApi[] {
  return manifestIndexFor(manifest).apisByLocale.get(targetLocale) ?? [];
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

export function operationTag(
  operation: ApiContractOperation,
  locale?: string | null,
): string {
  return operation.tags[0] ?? untaggedLabel(locale);
}

export function schemaAnchor(name: string): string {
  return "schema-" + name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
}

export function operationGroups(
  contract: ApiDefinitionContract,
  operations: ApiContractOperation[],
  locale?: string | null,
): ApiOperationGroup[] {
  const declared = new Map(
    contract.tags.map((tag) => [tag.name, tag.description ?? null]),
  );
  const untagged = untaggedLabel(locale);
  const buckets = new Map<string, ApiContractOperation[]>();
  for (const operation of operations) {
    const tag = operation.tags[0] ?? untagged;
    buckets.set(tag, [...(buckets.get(tag) ?? []), operation]);
  }
  const names = [...buckets.keys()].sort((left, right) => {
    if (left === untagged) return 1;
    if (right === untagged) return -1;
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

/**
 * 大型契约（超过 30 个接口且多于 1 个 Tag 分组）默认折叠次要 Tag 分组，
 * 避免 290+ 接口全量平铺造成阅读与 DOM 定位疲劳；小规模契约默认全展开。
 */
export function shouldCollapseTagGroups(
  groups: ApiOperationGroup[],
  operations: ApiContractOperation[],
): boolean {
  return operations.length > 30 && groups.length > 1;
}

export function shouldCollapseSchemas(schemas: ApiContractSchema[]): boolean {
  return schemas.length > 30;
}

/**
 * 超过此阈值的 API 契约不再把所有端点与 Schema 一次性吐入单页 HTML，
 * 而是按概览 / 单端点 / 模型目录 / 单模型拆分为独立路由，避免百兆级 DOM 卡死浏览器。
 */
export const API_SPLIT_OPERATION_THRESHOLD = 20;
export const API_SPLIT_SCHEMA_THRESHOLD = 40;

export function shouldSplitApiPages(
  contract: Pick<ApiDefinitionContract, "operations" | "schemas">,
): boolean {
  return (
    contract.operations.length > API_SPLIT_OPERATION_THRESHOLD ||
    contract.schemas.length > API_SPLIT_SCHEMA_THRESHOLD
  );
}

export type ApiSubpageTarget =
  | { kind: "operation"; operationIndex: number }
  | { kind: "schemas" }
  | { kind: "schema"; schemaIndex: number };

export interface ApiSubpageRouteEntry {
  slug: string;
  route: string;
  apiPage: ApiSubpageTarget;
}

export interface ApiSubpageIndex {
  schemasRoute: string;
  operationRoutes: string[];
  schemaRoutes: string[];
  schemaRouteByName: Map<string, string>;
  anchorToRoute: Map<string, string>;
  subpageBySlug: Map<string, ApiSubpageTarget>;
  entries: ApiSubpageRouteEntry[];
}

export function buildApiSubpageIndex(
  api: Pick<PublicationApi, "route">,
  contract: Pick<ApiDefinitionContract, "operations" | "schemas">,
): ApiSubpageIndex {
  const baseRoute = api.route.replace(/\/+$/, "");
  const baseSlug = baseRoute.replace(/^\/+/, "");
  const schemasRoute = `${baseRoute}/schemas`;
  const schemasSlug = baseSlug ? `${baseSlug}/schemas` : "schemas";

  const subpageBySlug = new Map<string, ApiSubpageTarget>();
  const anchorToRoute = new Map<string, string>();
  const entries: ApiSubpageRouteEntry[] = [];

  subpageBySlug.set(schemasSlug, { kind: "schemas" });
  entries.push({
    slug: schemasSlug,
    route: schemasRoute,
    apiPage: { kind: "schemas" },
  });

  const usedSlugs = new Set<string>([schemasSlug]);
  const operationRoutes: string[] = [];
  contract.operations.forEach((operation, operationIndex) => {
    const anchor = operationAnchor(operation, operationIndex);
    let subSlug = anchor;
    if (usedSlugs.has(`${baseSlug}/${subSlug}`)) {
      subSlug = `${anchor}-${operationIndex}`;
    }
    const route = `${baseRoute}/${subSlug}`;
    const slug = baseSlug ? `${baseSlug}/${subSlug}` : subSlug;
    usedSlugs.add(slug);
    operationRoutes.push(route);
    const apiPage: ApiSubpageTarget = { kind: "operation", operationIndex };
    subpageBySlug.set(slug, apiPage);
    anchorToRoute.set(anchor, route);
    entries.push({ slug, route, apiPage });
  });

  const schemaRoutes: string[] = [];
  const schemaRouteByName = new Map<string, string>();
  contract.schemas.forEach((schema, schemaIndex) => {
    const anchor = schemaAnchor(schema.name);
    let subSlug = anchor;
    const candidateSlug = baseSlug ? `${baseSlug}/${subSlug}` : subSlug;
    if (usedSlugs.has(candidateSlug)) {
      subSlug = `${anchor}-${schemaIndex}`;
    }
    const route = `${baseRoute}/${subSlug}`;
    const slug = baseSlug ? `${baseSlug}/${subSlug}` : subSlug;
    usedSlugs.add(slug);
    schemaRoutes.push(route);
    schemaRouteByName.set(schema.name, route);
    const apiPage: ApiSubpageTarget = { kind: "schema", schemaIndex };
    subpageBySlug.set(slug, apiPage);
    if (!anchorToRoute.has(anchor)) {
      anchorToRoute.set(anchor, route);
    }
    entries.push({ slug, route, apiPage });
  });

  return {
    schemasRoute,
    operationRoutes,
    schemaRoutes,
    schemaRouteByName,
    anchorToRoute,
    subpageBySlug,
    entries,
  };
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
  name: string | null | undefined,
): ApiContractSchema | null {
  if (!name) return null;
  return contract.schemas.find((schema) => schema.name === name) ?? null;
}

// ---------------------------------------------------------------------------
// Types, constraints and security semantics mirror P6-T004's frozen contract.

/** The 3.1 null type is already normalized into nullable by the backend. */
export function typeLabel(value: TypeLike): string {
  if ("ref" in value && value.ref) return value.ref;
  const items = value.items ?? null;
  if (items) return `array<${typeLabel(items)}>`;
  const additional = value.additionalProperties ?? null;
  const hasProps =
    "properties" in value && Array.isArray(value.properties)
      ? value.properties.length > 0
      : false;
  if (additional && !hasProps) {
    return `map<string, ${typeLabel(additional)}>`;
  }
  const variants = value.variants ?? [];
  if (variants.length > 0 && (value.type === "union" || !value.type)) {
    const joiner = value.variantKind === "allOf" ? " & " : " | ";
    const preview = variants.slice(0, 3).map(typeLabel).join(joiner);
    return variants.length > 3 ? `${preview}${joiner}…` : preview;
  }
  return value.type || "unknown";
}

export function formatTypeSignature(value: TypeLike): string {
  const base = typeLabel(value);
  const hasRef = "ref" in value && Boolean(value.ref);
  if (
    !hasRef &&
    !value.items &&
    !value.additionalProperties &&
    value.format &&
    !base.includes(`<${value.format}>`)
  ) {
    return `${base}<${value.format}>`;
  }
  return base;
}

export function typeRefSchemaName(
  typeRef: ApiContractTypeRef | ApiContractSchemaProperty | null | undefined,
): string | null {
  if (!typeRef) return null;
  if (typeRef.ref) return typeRef.ref;
  let current = typeRef.items ?? null;
  let guard = 0;
  while (current && guard < 8) {
    if (current.ref) return current.ref;
    current = current.items ?? null;
    guard += 1;
  }
  if (typeRef.additionalProperties?.ref) {
    return typeRef.additionalProperties.ref;
  }
  return null;
}

function isConstraintsObject(
  input:
    | ApiContractSchemaProperty
    | ApiContractTypeRef
    | ApiContractSchema
    | ApiContractConstraints,
): input is ApiContractConstraints {
  return (
    "minLength" in input ||
    "maxLength" in input ||
    "minimum" in input ||
    "maximum" in input ||
    "pattern" in input ||
    "default" in input ||
    "minItems" in input ||
    "maxItems" in input ||
    "uniqueItems" in input ||
    "exclusiveMinimum" in input ||
    "exclusiveMaximum" in input ||
    "multipleOf" in input ||
    "const" in input
  );
}

/** 提取全部 13 项 OpenAPI / JSON Schema 校验约束标签（兼容缺省可选字段）。 */
export function constraintLabels(
  source:
    | ApiContractSchemaProperty
    | ApiContractTypeRef
    | ApiContractSchema
    | ApiContractConstraints
    | null
    | undefined,
  locale?: string | null,
): string[] {
  if (!source) return [];
  const constraints =
    "constraints" in source
      ? source.constraints
      : isConstraintsObject(source)
        ? source
        : undefined;
  if (!constraints) return [];

  const t = readerMessages(locale).api;
  const labels: string[] = [];
  if (constraints.const !== undefined && constraints.const !== null) {
    labels.push(t.constraintConst(constraints.const));
  }
  if (constraints.minLength !== undefined && constraints.minLength !== null) {
    labels.push(t.constraintMinLength(constraints.minLength));
  }
  if (constraints.maxLength !== undefined && constraints.maxLength !== null) {
    labels.push(t.constraintMaxLength(constraints.maxLength));
  }
  if (constraints.minimum !== undefined && constraints.minimum !== null) {
    labels.push(t.constraintMinimum(String(constraints.minimum)));
  }
  if (
    constraints.exclusiveMinimum !== undefined &&
    constraints.exclusiveMinimum !== null
  ) {
    labels.push(
      t.constraintExclusiveMinimum(String(constraints.exclusiveMinimum)),
    );
  }
  if (constraints.maximum !== undefined && constraints.maximum !== null) {
    labels.push(t.constraintMaximum(String(constraints.maximum)));
  }
  if (
    constraints.exclusiveMaximum !== undefined &&
    constraints.exclusiveMaximum !== null
  ) {
    labels.push(
      t.constraintExclusiveMaximum(String(constraints.exclusiveMaximum)),
    );
  }
  if (constraints.multipleOf !== undefined && constraints.multipleOf !== null) {
    labels.push(t.constraintMultipleOf(String(constraints.multipleOf)));
  }
  if (constraints.minItems !== undefined && constraints.minItems !== null) {
    labels.push(t.constraintMinItems(constraints.minItems));
  }
  if (constraints.maxItems !== undefined && constraints.maxItems !== null) {
    labels.push(t.constraintMaxItems(constraints.maxItems));
  }
  if (constraints.uniqueItems === true) {
    labels.push(t.constraintUniqueItems);
  }
  if (constraints.pattern) {
    labels.push(t.constraintPattern(constraints.pattern));
  }
  if (constraints.default !== undefined && constraints.default !== null) {
    labels.push(t.constraintDefault(constraints.default));
  }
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
  locale?: string | null,
): string {
  const t = readerMessages(locale).api;
  if (requirementIsAnonymous(requirement)) return t.securityAnonRequirement;
  return requirementSchemes(requirement)
    .map(({ name, scopes }) =>
      scopes.length === 0 ? name : t.scopedScheme(name, scopes.join(", ")),
    )
    .join(t.requirementAnd);
}

export function securityLabel(
  operation: ApiContractOperation,
  rootSecurity: ApiContractSecurityRequirement[],
  locale?: string | null,
): string {
  const t = readerMessages(locale).api;
  const effective = effectiveSecurity(operation, rootSecurity);
  if (effective.source === "operation") {
    if (effective.requirements.length === 0) return t.securityDisabledShort;
    return `${t.securityExplicit}${effective.requirements
      .map((requirement) => requirementLabel(requirement, locale))
      .join(t.requirementOr)}`;
  }
  if (effective.requirements.length === 0) return t.securityUndeclared;
  return `${t.securityInherited}${effective.requirements
    .map((requirement) => requirementLabel(requirement, locale))
    .join(t.requirementOr)}`;
}

export function schemeTypeLabel(type: string, locale?: string | null): string {
  const t = readerMessages(locale).api;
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
      return t.typeUnknown;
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
// Schema usage, non-object summaries and recursive references.

function collectPropertyRefs(
  property: ApiContractSchemaProperty,
  sink: Set<string>,
  visitedObjects: Set<object>,
): void {
  if (visitedObjects.has(property)) return;
  visitedObjects.add(property);
  if (property.ref) sink.add(property.ref);
  collectTypeRefs(property.items ?? null, sink, visitedObjects);
  collectTypeRefs(property.additionalProperties ?? null, sink, visitedObjects);
  for (const variant of property.variants ?? []) {
    collectTypeRefs(variant, sink, visitedObjects);
  }
  for (const child of property.properties ?? []) {
    collectPropertyRefs(child, sink, visitedObjects);
  }
}

function collectTypeRefs(
  schema: ApiContractTypeRef | null | undefined,
  sink: Set<string>,
  visitedObjects = new Set<object>(),
): void {
  if (!schema || visitedObjects.has(schema)) return;
  visitedObjects.add(schema);
  if (schema.ref) sink.add(schema.ref);
  collectTypeRefs(schema.items ?? null, sink, visitedObjects);
  collectTypeRefs(schema.additionalProperties ?? null, sink, visitedObjects);
  for (const variant of schema.variants ?? []) {
    collectTypeRefs(variant, sink, visitedObjects);
  }
  for (const prop of schema.properties ?? []) {
    collectPropertyRefs(prop, sink, visitedObjects);
  }
}

function operationReferences(
  operation: ApiContractOperation,
  sink: Set<string>,
): void {
  for (const parameter of operation.parameters) {
    collectTypeRefs(parameter.schema, sink);
  }
  if (operation.requestBody) {
    collectTypeRefs(operation.requestBody.schema, sink);
    for (const media of operation.requestBody.mediaTypes ?? []) {
      collectTypeRefs(media.schema, sink);
    }
  }
  for (const response of operation.responses) {
    collectTypeRefs(response.schema, sink);
    for (const media of response.mediaTypes ?? []) {
      collectTypeRefs(media.schema, sink);
    }
    for (const header of response.headers ?? []) {
      collectTypeRefs(header.schema, sink);
    }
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
    if (operation.requestBody) {
      collectTypeRefs(operation.requestBody.schema, requestRefs);
      for (const media of operation.requestBody.mediaTypes ?? []) {
        collectTypeRefs(media.schema, requestRefs);
      }
    }
    mark(requestRefs, "request");

    const responseRefs = new Set<string>();
    for (const response of operation.responses) {
      collectTypeRefs(response.schema, responseRefs);
      for (const media of response.mediaTypes ?? []) {
        collectTypeRefs(media.schema, responseRefs);
      }
      for (const header of response.headers ?? []) {
        collectTypeRefs(header.schema, responseRefs);
      }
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
  const visitedObjects = new Set<object>();
  for (const property of schema.properties) {
    collectPropertyRefs(property, refs, visitedObjects);
  }
  collectTypeRefs(schema.items ?? null, refs, visitedObjects);
  collectTypeRefs(schema.additionalProperties ?? null, refs, visitedObjects);
  for (const variant of schema.variants ?? []) {
    collectTypeRefs(variant, refs, visitedObjects);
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
  return schemaByName(contract, typeRefSchemaName(typeRef));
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

export function schemaToTypeRef(schema: ApiContractSchema): ApiContractTypeRef {
  return {
    type: schema.type,
    format: schema.format,
    nullable: schema.nullable,
    ref: schema.name,
    items: schema.items ?? null,
    description: schema.description,
    enum: schema.enum,
    constraints: schema.constraints,
    additionalProperties: schema.additionalProperties ?? null,
    required: schema.required,
    properties: schema.properties,
    variantKind: schema.variantKind ?? null,
    variants: schema.variants,
    example: schema.example,
  };
}

export function isNonObjectSchema(schema: ApiContractSchema): boolean {
  if (schema.properties.length > 0) return false;
  if (schema.type !== "object") return true;
  return Boolean(
    schema.additionalProperties ||
    schema.items ||
    (schema.enum && schema.enum.length > 0) ||
    (schema.variants && schema.variants.length > 0) ||
    schema.oneOf.length > 0 ||
    schema.anyOf.length > 0,
  );
}

export function schemaSummaryMeta(
  schema: ApiContractSchema,
  locale?: string | null,
): string {
  const t = readerMessages(locale).api;
  const enumCount = schema.enum?.length ?? 0;
  if (enumCount > 0) {
    return t.schemaMetaEnum(formatTypeSignature(schema), enumCount);
  }
  if (schema.items) {
    return t.schemaMetaArray(typeLabel(schema));
  }
  if (schema.additionalProperties && schema.properties.length === 0) {
    return t.schemaMetaMap(typeLabel(schema));
  }
  const variantCount =
    schema.variants?.length ||
    schema.oneOf.length ||
    schema.anyOf.length ||
    (schema.properties.length === 0 ? schema.allOf.length : 0);
  if (variantCount > 0 && schema.properties.length === 0) {
    const kind =
      schema.variantKind ??
      (schema.oneOf.length > 0
        ? "oneOf"
        : schema.anyOf.length > 0
          ? "anyOf"
          : "union");
    return t.schemaMetaVariant(kind, variantCount);
  }
  if (schema.properties.length > 0) {
    return t.schemaMetaObject(schema.type, schema.properties.length);
  }
  if (schema.type !== "object") {
    return t.schemaMetaAlias(formatTypeSignature(schema));
  }
  return t.schemaMetaEmptyObject;
}

export function parameterEnumValues(
  contract: ApiDefinitionContract,
  parameter: ApiContractParameter,
): string[] {
  if (parameter.schema.enum && parameter.schema.enum.length > 0) {
    return parameter.schema.enum;
  }
  if (parameter.schema.ref) {
    return schemaByName(contract, parameter.schema.ref)?.enum ?? [];
  }
  if (parameter.schema.items?.enum && parameter.schema.items.enum.length > 0) {
    return parameter.schema.items.enum;
  }
  if (parameter.schema.items?.ref) {
    return schemaByName(contract, parameter.schema.items.ref)?.enum ?? [];
  }
  return [];
}

export function parameterConstraints(
  contract: ApiDefinitionContract,
  parameter: ApiContractParameter,
  locale?: string | null,
): string[] {
  const direct = constraintLabels(parameter.schema.constraints, locale);
  if (direct.length > 0) return direct;
  if (parameter.schema.ref) {
    const target = schemaByName(contract, parameter.schema.ref);
    return constraintLabels(target?.constraints, locale);
  }
  if (parameter.schema.items?.constraints) {
    return constraintLabels(parameter.schema.items.constraints, locale);
  }
  return [];
}

export function formatInlineExample(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function parameterExampleText(
  parameter: ApiContractParameter,
): string | null {
  const val =
    parameter.example !== undefined
      ? parameter.example
      : parameter.schema.example !== undefined
        ? parameter.schema.example
        : undefined;
  return formatInlineExample(val);
}

export function isJsonMediaType(contentType: string): boolean {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    normalized === "application/json" ||
    normalized === "text/json" ||
    normalized.endsWith("+json")
  );
}

export function resolveMediaTypes(carrier: {
  contentTypes: string[];
  schema: ApiContractTypeRef;
  mediaTypes?: ApiContractMediaType[];
  example?: unknown;
}): ApiContractMediaType[] {
  if (carrier.mediaTypes && carrier.mediaTypes.length > 0) {
    return carrier.mediaTypes;
  }
  if (carrier.contentTypes.length > 0) {
    return carrier.contentTypes.map((ct) => ({
      contentType: ct,
      schema: carrier.schema,
      ...(carrier.example !== undefined ? { example: carrier.example } : {}),
    }));
  }
  if (carrier.schema.type !== "unknown" || carrier.schema.ref) {
    return [
      {
        contentType: "application/json",
        schema: carrier.schema,
        ...(carrier.example !== undefined ? { example: carrier.example } : {}),
      },
    ];
  }
  return [];
}

export function preferredMediaIndex(
  mediaTypes: ApiContractMediaType[],
): number {
  if (mediaTypes.length === 0) return 0;
  for (const target of ["application/json", "application/problem+json"]) {
    const idx = mediaTypes.findIndex((m) => m.contentType === target);
    if (idx !== -1) return idx;
  }
  const jsonLike = mediaTypes.findIndex((m) => isJsonMediaType(m.contentType));
  return jsonLike !== -1 ? jsonLike : 0;
}

// ---------------------------------------------------------------------------
// Deterministic & native examples. Native OpenAPI example/examples take
// precedence; missing examples fall back to deterministic placeholders derived
// from the pinned contract (enum/const/default/format/constraints/variants).

const MAX_EXAMPLE_DEPTH = 6;

function coerceSampleString(type: string, raw: string): unknown {
  if (type === "integer") {
    const n = Number(raw);
    if (!Number.isNaN(n)) return Math.trunc(n);
  }
  if (type === "number") {
    const n = Number(raw);
    if (!Number.isNaN(n)) return n;
  }
  if (type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
  }
  return raw;
}

function sampleString(
  property: ApiContractSchemaProperty | null,
  typeRef: ApiContractTypeRef | null,
  constraintsOverride?: ApiContractConstraints | null,
  enumOverride?: string[],
): string {
  const constraints =
    constraintsOverride ?? property?.constraints ?? typeRef?.constraints;
  if (constraints?.const !== undefined && constraints.const !== null) {
    return constraints.const;
  }
  const enumValue =
    enumOverride?.[0] ?? property?.enum[0] ?? typeRef?.enum?.[0] ?? null;
  if (enumValue) return enumValue;
  const fallback = constraints?.default ?? null;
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
    default: {
      const base = "string";
      const minLen = constraints?.minLength ?? null;
      const maxLen = constraints?.maxLength ?? null;
      if (maxLen !== null && maxLen > 0 && maxLen < base.length) {
        return base.slice(0, maxLen);
      }
      if (minLen !== null && minLen > base.length && minLen <= 64) {
        return base.padEnd(minLen, "x");
      }
      return base;
    }
  }
}

function numericSample(
  property: ApiContractSchemaProperty | null,
  typeRef: ApiContractTypeRef | null,
  constraintsOverride?: ApiContractConstraints | null,
  enumOverride?: string[],
): number {
  const constraints =
    constraintsOverride ?? property?.constraints ?? typeRef?.constraints;
  const type = property?.type ?? typeRef?.type ?? "number";
  if (constraints?.const !== undefined && constraints.const !== null) {
    const val = coerceSampleString(type, constraints.const);
    if (typeof val === "number") return val;
  }
  const enumVal =
    enumOverride?.[0] ?? property?.enum[0] ?? typeRef?.enum?.[0] ?? null;
  if (enumVal !== null) {
    const val = coerceSampleString(type, enumVal);
    if (typeof val === "number") return val;
  }
  if (constraints?.default !== undefined && constraints.default !== null) {
    const val = coerceSampleString(type, constraints.default);
    if (typeof val === "number") return val;
  }
  const minimum = constraints?.minimum ?? null;
  if (minimum !== null) return minimum;
  const exclusiveMinimum = constraints?.exclusiveMinimum ?? null;
  if (exclusiveMinimum !== null) {
    return type === "integer"
      ? Math.floor(exclusiveMinimum) + 1
      : exclusiveMinimum + 0.5;
  }
  const maximum = constraints?.maximum ?? null;
  if (maximum !== null) return Math.min(maximum, 0);
  const exclusiveMaximum = constraints?.exclusiveMaximum ?? null;
  if (exclusiveMaximum !== null) {
    return type === "integer"
      ? Math.min(Math.ceil(exclusiveMaximum) - 1, 0)
      : Math.min(exclusiveMaximum - 0.5, 0);
  }
  const multipleOf = constraints?.multipleOf ?? null;
  if (multipleOf !== null && multipleOf > 0) return multipleOf;
  return 0;
}

function mergeVariantSamples(
  variants: ApiContractTypeRef[],
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
): unknown {
  const merged: Record<string, unknown> = {};
  let hasObject = false;
  for (const variant of variants) {
    const val = typeRefSample(variant, contract, depth, seen);
    if (val && typeof val === "object" && !Array.isArray(val)) {
      Object.assign(merged, val);
      hasObject = true;
    }
  }
  if (hasObject) return merged;
  return variants.length > 0
    ? typeRefSample(variants[0], contract, depth, seen)
    : {};
}

function propertySample(
  property: ApiContractSchemaProperty,
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
): unknown {
  if (property.example !== undefined) return property.example;
  if (property.properties && property.properties.length > 0) {
    return propertiesRecordSample(
      property.properties,
      contract,
      depth + 1,
      seen,
    );
  }
  if (property.additionalProperties && !property.ref && !property.items) {
    const val = typeRefSample(
      property.additionalProperties,
      contract,
      depth + 1,
      seen,
    );
    return { key: val ?? "value" };
  }
  if (property.variants && property.variants.length > 0 && !property.ref) {
    if (property.variantKind === "allOf") {
      return mergeVariantSamples(property.variants, contract, depth + 1, seen);
    }
    return typeRefSample(property.variants[0], contract, depth + 1, seen);
  }
  const typeRef: ApiContractTypeRef = {
    type: property.type,
    format: property.format,
    nullable: property.nullable,
    ref: property.ref,
    items: property.items ?? null,
    enum: property.enum,
    constraints: property.constraints,
    additionalProperties: property.additionalProperties ?? null,
    variantKind: property.variantKind ?? null,
    variants: property.variants,
    example: property.example,
  };
  return typeRefSample(typeRef, contract, depth, seen, property);
}

function propertiesRecordSample(
  properties: ApiContractSchemaProperty[],
  contract: ApiDefinitionContract,
  depth: number,
  seen: Set<string>,
): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  for (const property of properties.slice(0, 40)) {
    if (property.deprecated) continue;
    value[property.name] = propertySample(property, contract, depth, seen);
  }
  return value;
}

export function typeRefSample(
  typeRef: ApiContractTypeRef,
  contract: ApiDefinitionContract,
  depth = 0,
  seen = new Set<string>(),
  property: ApiContractSchemaProperty | null = null,
): unknown {
  if (depth > MAX_EXAMPLE_DEPTH) return null;
  if (property === null && typeRef.example !== undefined) {
    return typeRef.example;
  }
  if (typeRef.ref) {
    if (seen.has(typeRef.ref)) return null;
    const schema = schemaByName(contract, typeRef.ref);
    if (!schema) return null;
    if (schema.example !== undefined) return schema.example;
    return schemaSample(
      schema,
      contract,
      depth + 1,
      new Set(seen).add(typeRef.ref),
    );
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return propertiesRecordSample(
      typeRef.properties,
      contract,
      depth + 1,
      seen,
    );
  }
  if (typeRef.variants && typeRef.variants.length > 0) {
    if (typeRef.variantKind === "allOf") {
      return mergeVariantSamples(typeRef.variants, contract, depth + 1, seen);
    }
    return typeRefSample(typeRef.variants[0], contract, depth + 1, seen);
  }
  if (typeRef.type === "array" || typeRef.items) {
    if (!typeRef.items) return [];
    const item = typeRefSample(typeRef.items, contract, depth + 1, seen);
    return item === null ? [] : [item];
  }
  if (typeRef.additionalProperties) {
    const val = typeRefSample(
      typeRef.additionalProperties,
      contract,
      depth + 1,
      seen,
    );
    return { key: val ?? "value" };
  }
  switch (typeRef.type) {
    case "string":
    case "enum":
      return sampleString(property, typeRef);
    case "integer":
    case "number":
      return numericSample(property, typeRef);
    case "boolean": {
      const def =
        property?.constraints.default ?? typeRef.constraints?.default ?? null;
      if (def === "true") return true;
      return false;
    }
    case "object":
      return {};
    default:
      return null;
  }
}

export function schemaSample(
  schema: ApiContractSchema,
  contract: ApiDefinitionContract,
  depth = 0,
  seen = new Set<string>(),
): unknown {
  if (depth > MAX_EXAMPLE_DEPTH) return null;
  if (schema.cycle && seen.has(schema.name) && depth > 0) return null;
  if (schema.example !== undefined) return schema.example;
  const nextSeen = new Set(seen).add(schema.name);
  const properties = resolveAllOfProperties(contract, schema, nextSeen).slice(
    0,
    40,
  );
  if (properties.length > 0) {
    return propertiesRecordSample(properties, contract, depth + 1, nextSeen);
  }
  if (schema.variants && schema.variants.length > 0) {
    if (schema.variantKind === "allOf") {
      return mergeVariantSamples(
        schema.variants,
        contract,
        depth + 1,
        nextSeen,
      );
    }
    return typeRefSample(schema.variants[0], contract, depth + 1, nextSeen);
  }
  if (schema.oneOf.length > 0) {
    const target = schemaByName(contract, schema.oneOf[0]);
    return target ? schemaSample(target, contract, depth + 1, nextSeen) : {};
  }
  if (schema.anyOf.length > 0) {
    const target = schemaByName(contract, schema.anyOf[0]);
    return target ? schemaSample(target, contract, depth + 1, nextSeen) : {};
  }
  if (schema.items) {
    const item = typeRefSample(schema.items, contract, depth + 1, nextSeen);
    return item === null ? [] : [item];
  }
  if (schema.type === "array") return [];
  if (schema.additionalProperties) {
    const val = typeRefSample(
      schema.additionalProperties,
      contract,
      depth + 1,
      nextSeen,
    );
    return { key: val ?? "value" };
  }
  switch (schema.type) {
    case "string":
    case "enum":
      return sampleString(null, null, schema.constraints, schema.enum);
    case "integer":
    case "number":
      return numericSample(null, null, schema.constraints, schema.enum);
    case "boolean":
      return schema.constraints?.default === "true";
    case "object":
      return {};
    default:
      return null;
  }
}

export interface SampleCandidate {
  id: string;
  label: string;
  sourceKind: "native" | "schema" | "generated";
  summary: string | null;
  description: string | null;
  value: unknown;
  text: string;
}

function formatExamplePayload(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
}

/**
 * 按优先级构造示例列表：
 * 1. MediaType.examples 命名示例（支持多示例切换）
 * 2. MediaType.example 或 RequestBody/Response 级 example
 * 3. TypeRef / Schema 原生 example
 * 4. 缺失原生示例时（当允许生成 JSON 时）回退到基于契约构造的确定性示例
 */
export function buildSampleCandidates(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: {
    mediaExample?: unknown;
    mediaExamples?: ApiContractNamedExample[];
    fallbackExample?: unknown;
    allowGenerated?: boolean;
    locale?: string | null;
  },
): SampleCandidate[] {
  const t = readerMessages(options?.locale).api;
  const candidates: SampleCandidate[] = [];
  const named = options?.mediaExamples ?? [];

  for (const entry of named) {
    candidates.push({
      id: `named:${entry.name}`,
      label: entry.summary ? `${entry.name} · ${entry.summary}` : entry.name,
      sourceKind: "native",
      summary: entry.summary ?? null,
      description: entry.description ?? null,
      value: entry.value,
      text: formatExamplePayload(entry.value),
    });
  }

  if (options?.mediaExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:media",
      label: t.nativeExample,
      sourceKind: "native",
      summary: null,
      description: null,
      value: options.mediaExample,
      text: formatExamplePayload(options.mediaExample),
    });
  }

  if (options?.fallbackExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:carrier",
      label: t.nativeExample,
      sourceKind: "native",
      summary: null,
      description: null,
      value: options.fallbackExample,
      text: formatExamplePayload(options.fallbackExample),
    });
  }

  if (candidates.length === 0) {
    const schema = typeRef.ref ? schemaByName(contract, typeRef.ref) : null;
    if (typeRef.example !== undefined) {
      candidates.push({
        id: "native:typeref",
        label: t.schemaExample,
        sourceKind: "schema",
        summary: null,
        description: null,
        value: typeRef.example,
        text: formatExamplePayload(typeRef.example),
      });
    } else if (schema && schema.example !== undefined) {
      candidates.push({
        id: "native:schema",
        label: t.schemaExample,
        sourceKind: "schema",
        summary: null,
        description: null,
        value: schema.example,
        text: formatExamplePayload(schema.example),
      });
    }
  }

  if (candidates.length === 0 && options?.allowGenerated !== false) {
    const schema = schemaForTypeRef(contract, typeRef);
    const generated =
      schema && typeRef.ref
        ? schemaSample(schema, contract, 0, new Set([schema.name]))
        : typeRefSample(typeRef, contract, 0, new Set());
    if (generated !== null) {
      candidates.push({
        id: "generated",
        label: t.generatedExample,
        sourceKind: "generated",
        summary: null,
        description: null,
        value: generated,
        text: JSON.stringify(generated, null, 2),
      });
    }
  }

  return candidates;
}

export function requestExample(
  contract: ApiDefinitionContract,
  operation: ApiContractOperation,
): string | null {
  const body = operation.requestBody;
  if (!body) return null;
  const mediaList = resolveMediaTypes(body);
  if (mediaList.length === 0) return null;
  const jsonMedia =
    mediaList.find((m) => isJsonMediaType(m.contentType)) ?? null;
  if (!jsonMedia) return null;

  const candidates = buildSampleCandidates(contract, jsonMedia.schema, {
    mediaExample: jsonMedia.example,
    mediaExamples: jsonMedia.examples,
    fallbackExample: body.example,
    allowGenerated: true,
  });
  const first = candidates[0];
  if (!first) return null;
  return typeof first.value === "string"
    ? JSON.stringify(first.value)
    : first.text;
}

export function responseExample(
  contract: ApiDefinitionContract,
  response: ApiContractResponse,
): string | null {
  const mediaList = resolveMediaTypes(response);
  if (mediaList.length === 0) return null;
  const jsonMedia =
    mediaList.find((m) => isJsonMediaType(m.contentType)) ?? null;
  if (!jsonMedia || jsonMedia.schema.type === "unknown") {
    return null;
  }
  const candidates = buildSampleCandidates(contract, jsonMedia.schema, {
    mediaExample: jsonMedia.example,
    mediaExamples: jsonMedia.examples,
    fallbackExample: response.example,
    allowGenerated: true,
  });
  const first = candidates[0];
  if (!first) return null;
  return typeof first.value === "string"
    ? JSON.stringify(first.value)
    : first.text;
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
  if (!response || response.status === "204") return false;
  const mediaList = resolveMediaTypes(response);
  return mediaList.some(
    (m) => isJsonMediaType(m.contentType) && m.schema.type !== "unknown",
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
            `${encodeURIComponent(parameter.name)}=${encodeURIComponent(
              parameterExampleText(parameter) ??
                sampleValueForTypeRef(contract, parameter.schema),
            )}`,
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
  locale?: string | null,
): CodeHeaders {
  const t = readerMessages(locale).api;
  const effective = effectiveSecurity(operation, contract.security);
  const result: CodeHeaders = { headers: [], cookies: [], notes: [] };
  if (effective.requirements.length === 0) {
    result.notes.push(t.noAuthNeeded);
    return result;
  }
  const requirement = effective.requirements[0];
  result.notes.push(
    effective.requirements.length > 1
      ? t.multipleRequirements
      : t.usesRequirement(requirementLabel(requirement, locale)),
  );
  if (requirementIsAnonymous(requirement)) {
    result.notes.push(t.anonymousRequirement);
    return result;
  }
  for (const { name, scopes } of requirementSchemes(requirement)) {
    const scheme = securitySchemeFor(contract, name);
    const scopeNote = scopes.length ? t.scopeNote(scopes.join(", ")) : "";
    if (!scheme) {
      result.notes.push(t.schemeUndeclared(name, scopeNote));
      continue;
    }
    if (scheme.type === "http" && scheme.scheme === "bearer") {
      result.headers.push({
        name: "Authorization",
        value: "Bearer <TOKEN>",
      });
      result.notes.push(t.tokenPlaceholder(name));
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "header") {
      result.headers.push({
        name: scheme.paramName ?? name,
        value: "<API_KEY>",
      });
      result.notes.push(t.apiKeyPlaceholder(name));
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "cookie") {
      result.cookies.push({
        name: scheme.paramName ?? name,
        value: "<API_KEY>",
      });
      result.notes.push(t.apiKeyPlaceholder(name));
      continue;
    }
    if (scheme.type === "apiKey" && scheme.in === "query") {
      result.notes.push(t.apiKeyQuery(name, scheme.paramName ?? name));
      continue;
    }
    if (scheme.type === "oauth2" || scheme.type === "openIdConnect") {
      result.headers.push({
        name: "Authorization",
        value: "Bearer <TOKEN>",
      });
      result.notes.push(t.bearerPlaceholder(name, scopeNote));
      continue;
    }
    result.notes.push(
      t.schemeNoToken(name, scopeNote, schemeTypeLabel(scheme.type, locale)),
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
      value:
        parameterExampleText(parameter) ??
        sampleValueForTypeRef(contract, parameter.schema),
    }));
}

function contentType(operation: ApiContractOperation): string | null {
  const media = operation.requestBody
    ? resolveMediaTypes(operation.requestBody)
    : [];
  const jsonMedia = media.find((m) => isJsonMediaType(m.contentType));
  return jsonMedia?.contentType ?? null;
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
  locale?: string | null,
): string[] {
  const t = readerMessages(locale).api;
  const notes: string[] = [];
  notes.push(t.exampleGenerated);
  if (contract.servers.length === 0) notes.push(t.exampleBaseUrl);
  notes.push(...securityHeaders(contract, operation, locale).notes);
  return notes;
}

// ---------------------------------------------------------------------------
// Catalog helpers.

export function validationStateLabel(
  state: ApiPayload["validationState"],
  locale?: string | null,
): string {
  const t = readerMessages(locale).api;
  return state === "valid" ? t.validationValid : t.validationWarning;
}

export function responseStatusLabel(
  status: string,
  locale?: string | null,
): string {
  const t = readerMessages(locale).api;
  const numeric = Number(status);
  if (!Number.isInteger(numeric)) return status;
  if (numeric < 200) return t.statusInformational(status);
  if (numeric < 300) return t.statusSuccess(status);
  if (numeric < 400) return t.statusRedirect(status);
  if (numeric < 500) return t.statusClientError(status);
  return t.statusServerError(status);
}

// ---------------------------------------------------------------------------
// Nested property rows & variants expansion (supports ref, items, inline
// objects, additionalProperties and variants while preserving cycle folding).

export interface PropertyVariantInfo {
  label: string;
  type: string;
  format: string | null;
  nullable: boolean;
  ref: string | null;
  itemRef: string | null;
  description: string | null;
  enumValues: string[];
  constraints: string[];
  cycleFolded: boolean;
  nestedRows: NestedPropertyRow[];
}

export interface NestedPropertyRow {
  property: ApiContractSchemaProperty;
  label: string;
  constraints: string[];
  depth: number;
  path: string;
  cycleFolded: boolean;
  refSchemaName: string | null;
  itemRef: string | null;
  additionalPropertiesRef: string | null;
  enumValues: string[];
  itemEnums: string[];
  itemConstraints: string[];
  variantKind: ApiContractVariantKind | null;
  variants: PropertyVariantInfo[];
  exampleText: string | null;
}

function resolveAllOfProperties(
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
    for (const prop of resolveAllOfProperties(contract, base, nextVisited)) {
      merged.set(prop.name, prop);
    }
  }
  for (const prop of schema.properties) {
    merged.set(prop.name, prop);
  }
  return [...merged.values()];
}

function unwrapArrayItemRef(
  items: ApiContractTypeRef | null | undefined,
): string | null {
  let current = items ?? null;
  let guard = 0;
  while (current && guard < 8) {
    if (current.ref) return current.ref;
    current = current.items ?? null;
    guard += 1;
  }
  return null;
}

function unwrapArrayItemInlineProps(
  items: ApiContractTypeRef | null | undefined,
): ApiContractSchemaProperty[] {
  let current = items ?? null;
  let guard = 0;
  while (current && guard < 8) {
    if (current.properties && current.properties.length > 0) {
      return current.properties;
    }
    current = current.items ?? null;
    guard += 1;
  }
  return [];
}

function buildVariantInfos(
  contract: ApiDefinitionContract,
  rawVariants: ApiContractTypeRef[],
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  locale: string | null | undefined,
  maxDepth: number,
): PropertyVariantInfo[] {
  return rawVariants.map((variant, idx) => {
    const vRef = variant.ref ?? null;
    const vItemRef = unwrapArrayItemRef(variant.items);
    const vApRef = variant.additionalProperties?.ref ?? null;
    const targetRef = vRef ?? vItemRef ?? vApRef;
    const cycleFolded = Boolean(targetRef && ancestors.has(targetRef));
    const vPrefix = `${prefix}.variant[${idx}]`;
    const refSchema = vRef ? schemaByName(contract, vRef) : null;

    let nestedRows: NestedPropertyRow[] = [];
    if (!cycleFolded && depth < maxDepth) {
      if (refSchema) {
        nestedRows = walkSchemaRows(
          contract,
          refSchema,
          vPrefix,
          depth + 1,
          ancestors,
          locale,
          maxDepth,
        );
      } else if (variant.properties && variant.properties.length > 0) {
        nestedRows = walkPropertyListRows(
          contract,
          variant.properties,
          vPrefix,
          depth + 1,
          ancestors,
          locale,
          maxDepth,
        );
      } else if (vItemRef) {
        const itemSchema = schemaByName(contract, vItemRef);
        if (itemSchema) {
          nestedRows = walkSchemaRows(
            contract,
            itemSchema,
            `${vPrefix}[]`,
            depth + 1,
            ancestors,
            locale,
            maxDepth,
          );
        }
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(variant.items);
        if (inlineItemProps.length > 0) {
          nestedRows = walkPropertyListRows(
            contract,
            inlineItemProps,
            `${vPrefix}[]`,
            depth + 1,
            ancestors,
            locale,
            maxDepth,
          );
        }
      }
    }

    const enumValues =
      variant.enum && variant.enum.length > 0
        ? variant.enum
        : (refSchema?.enum ?? []);
    const directConstraints = constraintLabels(variant.constraints, locale);
    const constraints =
      directConstraints.length > 0
        ? directConstraints
        : constraintLabels(refSchema?.constraints, locale);

    return {
      label: formatTypeSignature(variant),
      type: typeLabel(variant),
      format: variant.format ?? refSchema?.format ?? null,
      nullable: variant.nullable,
      ref: vRef,
      itemRef: vItemRef,
      description: variant.description ?? refSchema?.description ?? null,
      enumValues,
      constraints,
      cycleFolded,
      nestedRows,
    };
  });
}

function walkPropertyListRows(
  contract: ApiDefinitionContract,
  properties: ApiContractSchemaProperty[],
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  locale: string | null | undefined,
  maxDepth: number,
): NestedPropertyRow[] {
  const rows: NestedPropertyRow[] = [];
  for (const property of properties) {
    const path = prefix ? `${prefix}.${property.name}` : property.name;
    const itemRef = unwrapArrayItemRef(property.items);
    const apRef = property.additionalProperties?.ref ?? null;
    const refSchemaName = property.ref ?? itemRef ?? apRef;
    const cycleFolded = Boolean(
      property.cycle || (refSchemaName && ancestors.has(refSchemaName)),
    );
    const targetSchema = property.ref
      ? schemaByName(contract, property.ref)
      : null;

    const enumValues =
      property.enum.length > 0 ? property.enum : (targetSchema?.enum ?? []);
    const directConstraints = constraintLabels(property, locale);
    const constraints =
      directConstraints.length > 0
        ? directConstraints
        : constraintLabels(targetSchema?.constraints, locale);

    const rawVariants =
      property.variants && property.variants.length > 0
        ? property.variants
        : targetSchema?.variants && targetSchema.variants.length > 0
          ? targetSchema.variants
          : [];
    const variantKind =
      property.variantKind ?? targetSchema?.variantKind ?? null;
    const variants =
      rawVariants.length > 0 && depth < maxDepth
        ? buildVariantInfos(
            contract,
            rawVariants,
            path,
            depth,
            ancestors,
            locale,
            maxDepth,
          )
        : [];

    rows.push({
      property,
      label: formatTypeSignature(property),
      constraints,
      depth,
      path,
      cycleFolded,
      refSchemaName,
      itemRef,
      additionalPropertiesRef: apRef,
      enumValues,
      itemEnums: property.items?.enum ?? [],
      itemConstraints: constraintLabels(property.items?.constraints, locale),
      variantKind,
      variants,
      exampleText: formatInlineExample(property.example),
    });

    if (!cycleFolded && depth < maxDepth) {
      if (targetSchema) {
        rows.push(
          ...walkSchemaRows(
            contract,
            targetSchema,
            path,
            depth + 1,
            ancestors,
            locale,
            maxDepth,
          ),
        );
      } else if (property.properties && property.properties.length > 0) {
        rows.push(
          ...walkPropertyListRows(
            contract,
            property.properties,
            path,
            depth + 1,
            ancestors,
            locale,
            maxDepth,
          ),
        );
      } else if (itemRef) {
        const itemSchema = schemaByName(contract, itemRef);
        if (itemSchema) {
          rows.push(
            ...walkSchemaRows(
              contract,
              itemSchema,
              `${path}[]`,
              depth + 1,
              ancestors,
              locale,
              maxDepth,
            ),
          );
        }
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(property.items);
        if (inlineItemProps.length > 0) {
          rows.push(
            ...walkPropertyListRows(
              contract,
              inlineItemProps,
              `${path}[]`,
              depth + 1,
              ancestors,
              locale,
              maxDepth,
            ),
          );
        } else if (apRef) {
          const apSchema = schemaByName(contract, apRef);
          if (apSchema) {
            rows.push(
              ...walkSchemaRows(
                contract,
                apSchema,
                `${path}{}`,
                depth + 1,
                ancestors,
                locale,
                maxDepth,
              ),
            );
          }
        } else if (
          property.additionalProperties?.properties &&
          property.additionalProperties.properties.length > 0
        ) {
          rows.push(
            ...walkPropertyListRows(
              contract,
              property.additionalProperties.properties,
              `${path}{}`,
              depth + 1,
              ancestors,
              locale,
              maxDepth,
            ),
          );
        }
      }
    }
  }
  return rows;
}

function walkSchemaRows(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  locale: string | null | undefined,
  maxDepth: number,
): NestedPropertyRow[] {
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schema.name);
  const props = resolveAllOfProperties(contract, schema, nextAncestors);
  return walkPropertyListRows(
    contract,
    props,
    prefix,
    depth,
    nextAncestors,
    locale,
    maxDepth,
  );
}

export function nestedPropertyRows(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  locale?: string | null,
  maxDepth = 4,
): NestedPropertyRow[] {
  return walkSchemaRows(
    contract,
    schema,
    "",
    0,
    new Set<string>(),
    locale,
    maxDepth,
  );
}

/** 为任意 TypeRef（命名引用、内联对象、数组元素、字典值）构建属性行。 */
export function typeRefPropertyRows(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  locale?: string | null,
  maxDepth = 4,
): NestedPropertyRow[] {
  if (typeRef.ref) {
    const schema = schemaByName(contract, typeRef.ref);
    return schema ? nestedPropertyRows(contract, schema, locale, maxDepth) : [];
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return walkPropertyListRows(
      contract,
      typeRef.properties,
      "",
      0,
      new Set<string>(),
      locale,
      maxDepth,
    );
  }
  if (typeRef.items) {
    return typeRefPropertyRows(contract, typeRef.items, locale, maxDepth);
  }
  if (typeRef.additionalProperties) {
    return typeRefPropertyRows(
      contract,
      typeRef.additionalProperties,
      locale,
      maxDepth,
    );
  }
  return [];
}
