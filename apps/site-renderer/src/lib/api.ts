// Pure reader helpers over one frozen Publication API payload (P6-T006).
// Everything here derives from the payload contract that was computed for the
// exact pinned DefinitionRevision; shared contract traversal, constraint
// ordering, property row building, and deterministic example synthesis are
// delegated to @docfabric/api-contract-model.
import {
  buildCoreSampleCandidates,
  buildNestedPropertyRows,
  buildSampleValueForSchema as buildCoreSampleValueForSchema,
  buildSampleValueForTypeRef as buildCoreSampleValueForTypeRef,
  buildTypeRefPropertyRows,
  effectiveSecurity,
  formatConstraintLabels,
  formatExamplePayload,
  formatTypeSignature,
  isJsonMediaType,
  parameterConstraints as coreParameterConstraints,
  parameterExampleText,
  requirementIsAnonymous,
  requirementSchemes,
  resolveMediaTypes,
  schemaByName,
  schemaForTypeRef,
  typeLabel,
  type ConstraintFormatter,
  type SampleGenerationOptions,
} from "@docfabric/api-contract-model";
import { readerMessages } from "./readerI18n.ts";
import { manifestIndexFor } from "./manifestIndex.ts";
import type {
  ApiContractMediaType,
  ApiContractNamedExample,
  ApiContractOperation,
  ApiContractParameter,
  ApiContractRequestBody,
  ApiContractResponse,
  ApiContractSchema,
  ApiContractSecurityRequirement,
  ApiContractSecurityScheme,
  ApiContractTypeRef,
  ApiDefinitionContract,
  ApiPayload,
  PublicationApi,
  PublicationManifest,
} from "../types";
import type {
  ConstraintSource,
  NestedPropertyRow,
  PropertyVariantInfo,
} from "@docfabric/api-contract-model";

export {
  effectiveSecurity,
  filterContractOperations as filterOperations,
  formatInlineExample,
  formatTypeSignature,
  isJsonMediaType,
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
  type NestedPropertyRow,
  type PropertyVariantInfo,
  type SchemaUsage,
  type TypeLike,
} from "@docfabric/api-contract-model";

const RENDERER_SAMPLE_OPTIONS: SampleGenerationOptions = {
  maxDepth: 7,
  skipDeprecatedProperties: true,
  maxPropertiesPerObject: 40,
  defaultNumber: 0,
  clampToMaximum: true,
  defaultBoolean: false,
  ignoreEmptyStringDefault: false,
  cycleFallback: "null",
  defaultBeforeEnum: false,
};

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

export function shouldCollapseTagGroups(
  groups: ApiOperationGroup[],
  operations: ApiContractOperation[],
): boolean {
  return operations.length > 30 && groups.length > 1;
}

export function shouldCollapseSchemas(schemas: ApiContractSchema[]): boolean {
  return schemas.length > 30;
}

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

function constraintFormatterForLocale(
  locale?: string | null,
): ConstraintFormatter {
  const t = readerMessages(locale).api;
  return {
    constLabel: (value) => t.constraintConst(value),
    minLength: (value) => t.constraintMinLength(value),
    maxLength: (value) => t.constraintMaxLength(value),
    minimum: (value) => t.constraintMinimum(String(value)),
    exclusiveMinimum: (value) => t.constraintExclusiveMinimum(String(value)),
    maximum: (value) => t.constraintMaximum(String(value)),
    exclusiveMaximum: (value) => t.constraintExclusiveMaximum(String(value)),
    multipleOf: (value) => t.constraintMultipleOf(String(value)),
    minItems: (value) => t.constraintMinItems(value),
    maxItems: (value) => t.constraintMaxItems(value),
    uniqueItems: () => t.constraintUniqueItems,
    pattern: (value) => t.constraintPattern(value),
    defaultLabel: (value) => t.constraintDefault(value),
  };
}

/** 提取全部 13 项 OpenAPI / JSON Schema 校验约束标签（兼容缺省可选字段）。 */
export function constraintLabels(
  source: ConstraintSource,
  locale?: string | null,
): string[] {
  return formatConstraintLabels(source, constraintFormatterForLocale(locale));
}

export function parameterConstraints(
  contract: ApiDefinitionContract,
  parameter: ApiContractParameter,
  locale?: string | null,
): string[] {
  return coreParameterConstraints(
    contract,
    parameter,
    constraintFormatterForLocale(locale),
  );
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

// Schema usage & summary helper.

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

function withEnsuredSchema(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
): ApiDefinitionContract {
  return schemaByName(contract, schema.name)
    ? contract
    : { ...contract, schemas: [schema, ...contract.schemas] };
}

export function typeRefSample(
  typeRef: ApiContractTypeRef,
  contract: ApiDefinitionContract,
  depth = 0,
  seen = new Set<string>(),
): unknown {
  return buildCoreSampleValueForTypeRef(
    contract,
    typeRef,
    seen,
    depth,
    RENDERER_SAMPLE_OPTIONS,
  );
}

export function schemaSample(
  schema: ApiContractSchema,
  contract: ApiDefinitionContract,
  depth = 0,
  seen = new Set<string>(),
): unknown {
  if (schema.cycle && seen.has(schema.name) && depth > 0) return null;
  const effectiveContract = withEnsuredSchema(contract, schema);
  return buildCoreSampleValueForSchema(
    effectiveContract,
    schema.name,
    seen,
    depth,
    RENDERER_SAMPLE_OPTIONS,
  );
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
  return buildCoreSampleCandidates(contract, typeRef, {
    mediaExample: options?.mediaExample,
    mediaExamples: options?.mediaExamples,
    fallbackExample: options?.fallbackExample,
    allowGenerated: options?.allowGenerated,
    labels: {
      nativeExample: t.nativeExample,
      schemaNativeExample: t.schemaExample,
      generatedExample: t.generatedExample,
    },
    generation: RENDERER_SAMPLE_OPTIONS,
  }).map((entry) => ({
    id: entry.id,
    label: entry.label,
    sourceKind: entry.sourceKind,
    summary: entry.summary,
    description: entry.description,
    value: entry.value,
    text:
      entry.sourceKind === "generated"
        ? JSON.stringify(entry.value, null, 2)
        : formatExamplePayload(entry.value),
  }));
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

export function nestedPropertyRows(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  locale?: string | null,
  maxDepth = 4,
): NestedPropertyRow[] {
  return buildNestedPropertyRows(withEnsuredSchema(contract, schema), schema, {
    maxDepth,
    constraintFormatter: constraintFormatterForLocale(locale),
    inheritRefMetadata: true,
    variantItemArraySuffix: "[]",
  });
}

/** 为任意 TypeRef（命名引用、内联对象、数组元素、字典值）构建属性行。 */
export function typeRefPropertyRows(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  locale?: string | null,
  maxDepth = 4,
): NestedPropertyRow[] {
  return buildTypeRefPropertyRows(contract, typeRef, {
    maxDepth,
    constraintFormatter: constraintFormatterForLocale(locale),
    inheritRefMetadata: true,
    variantItemArraySuffix: "[]",
  });
}
