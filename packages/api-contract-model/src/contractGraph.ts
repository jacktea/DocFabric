import {
  formatConstraintLabels,
  type ConstraintFormatter,
} from "./constraints.ts";
import type {
  ApiContractConstraints,
  ApiContractMediaType,
  ApiContractOperation,
  ApiContractParameter,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityRequirement,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "./types.ts";

export type TypeLike =
  ApiContractTypeRef | ApiContractSchemaProperty | ApiContractSchema;

export interface EffectiveSecurity {
  requirements: ApiContractSecurityRequirement[];
  /** operation = explicit declaration (including []); root = inherited. */
  source: "operation" | "root";
}

export interface SchemaUsage {
  request: boolean;
  response: boolean;
}

export function schemaByName(
  contract: ApiDefinitionContract,
  name: string | null | undefined,
): ApiContractSchema | null {
  if (!name) return null;
  return contract.schemas.find((schema) => schema.name === name) ?? null;
}

/**
 * Resolve display type label. OpenAPI 3.1 `null` is normalized to `nullable`
 * by the backend, so `"null"` never appears in type labels.
 */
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

/** Return formatted signature including `<format>` when applicable (e.g. `string<uuid>`). */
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

export function schemaForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
): ApiContractSchema | null {
  const name = typeRefSchemaName(typeRef);
  return name ? schemaByName(contract, name) : null;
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

export function filterContractOperations(
  operations: readonly ApiContractOperation[],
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
  formatter?: ConstraintFormatter,
): string[] {
  const direct = formatConstraintLabels(
    parameter.schema.constraints,
    formatter,
  );
  if (direct.length > 0) return direct;
  if (parameter.schema.ref) {
    const target = schemaByName(contract, parameter.schema.ref);
    return formatConstraintLabels(target?.constraints, formatter);
  }
  if (parameter.schema.items?.constraints) {
    return formatConstraintLabels(
      parameter.schema.items.constraints,
      formatter,
    );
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

export function resolveAllOfProperties(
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

export function unwrapArrayItemRef(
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

export function unwrapArrayItemInlineProps(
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

export function coerceConstraints(
  constraints?: ApiContractConstraints | null,
): ApiContractConstraints | null | undefined {
  return constraints;
}
