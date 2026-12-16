import { resolveAllOfProperties, schemaByName } from "./contractGraph.ts";
import type {
  ApiContractConstraints,
  ApiContractNamedExample,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "./types.ts";

export interface SampleGenerationOptions {
  /** Maximum object/type recursion depth (exclusive for stop condition). */
  maxDepth?: number;
  /** Skip deprecated object properties when generating examples. */
  skipDeprecatedProperties?: boolean;
  /** Cap properties per object when generating large schema examples. */
  maxPropertiesPerObject?: number;
  /** Default number placeholder when no constraints/enum apply. */
  defaultNumber?: 0 | 1;
  /** Clamp maximum constraint toward 0 (`Math.min(maximum, 0)`). */
  clampToMaximum?: boolean;
  /** Default boolean placeholder when no constraint/enum sets boolean value. */
  defaultBoolean?: boolean;
  /** Ignore empty-string default constraints (`default === ""`). */
  ignoreEmptyStringDefault?: boolean;
  /** Fallback value when a cyclic `$ref` is encountered on a property. */
  cycleFallback?: "empty-or-null" | "null";
  /** Prefer `constraints.default` over `enum[0]` when synthesizing placeholders. */
  defaultBeforeEnum?: boolean;
}

interface NormalizedSampleOptions {
  maxDepth: number;
  skipDeprecatedProperties: boolean;
  maxPropertiesPerObject: number | null;
  defaultNumber: 0 | 1;
  clampToMaximum: boolean;
  defaultBoolean: boolean;
  ignoreEmptyStringDefault: boolean;
  cycleFallback: "empty-or-null" | "null";
  defaultBeforeEnum: boolean;
}

function normalizeSampleOptions(
  options?: SampleGenerationOptions,
): NormalizedSampleOptions {
  return {
    maxDepth: options?.maxDepth ?? 5,
    skipDeprecatedProperties: options?.skipDeprecatedProperties ?? false,
    maxPropertiesPerObject: options?.maxPropertiesPerObject ?? null,
    defaultNumber: options?.defaultNumber ?? 1,
    clampToMaximum: options?.clampToMaximum ?? false,
    defaultBoolean: options?.defaultBoolean ?? true,
    ignoreEmptyStringDefault: options?.ignoreEmptyStringDefault ?? true,
    cycleFallback: options?.cycleFallback ?? "empty-or-null",
    defaultBeforeEnum: options?.defaultBeforeEnum ?? true,
  };
}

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

/**
 * Deterministic scalar placeholder shared across admin & reader views.
 * Unified defaults:
 * - `uuid`: `"01950000-0000-7000-8000-000000000001"`
 * - `date-time`: `"2026-01-01T00:00:00Z"`
 * - `date`: `"2026-01-01"`
 * - `email`: `"user@example.com"`
 * - `uri` / `url`: `"https://example.invalid/resource"`
 */
function sampleScalar(
  type: string,
  format: string | null,
  enumValues: string[],
  constraints: ApiContractConstraints | null | undefined,
  opts: NormalizedSampleOptions,
): unknown {
  if (constraints?.const !== undefined && constraints.const !== null) {
    return coerceSampleString(type, constraints.const);
  }
  const hasDefault =
    constraints?.default !== undefined &&
    constraints.default !== null &&
    (!opts.ignoreEmptyStringDefault || constraints.default !== "");
  if (opts.defaultBeforeEnum && hasDefault) {
    return coerceSampleString(type, constraints!.default!);
  }
  if (enumValues.length > 0) {
    return coerceSampleString(type, enumValues[0]);
  }
  if (!opts.defaultBeforeEnum && hasDefault) {
    return coerceSampleString(type, constraints!.default!);
  }
  if (type === "integer") {
    if (
      constraints?.exclusiveMinimum !== undefined &&
      constraints.exclusiveMinimum !== null
    ) {
      return Math.floor(constraints.exclusiveMinimum) + 1;
    }
    if (constraints?.minimum !== undefined && constraints.minimum !== null) {
      return Math.ceil(constraints.minimum);
    }
    if (opts.clampToMaximum) {
      if (constraints?.maximum !== undefined && constraints.maximum !== null) {
        return Math.min(constraints.maximum, 0);
      }
      if (
        constraints?.exclusiveMaximum !== undefined &&
        constraints.exclusiveMaximum !== null
      ) {
        return Math.min(Math.ceil(constraints.exclusiveMaximum) - 1, 0);
      }
    }
    if (
      constraints?.multipleOf !== undefined &&
      constraints.multipleOf !== null &&
      constraints.multipleOf > 0
    ) {
      return Math.ceil(constraints.multipleOf);
    }
    return opts.defaultNumber;
  }
  if (type === "number") {
    if (
      constraints?.exclusiveMinimum !== undefined &&
      constraints.exclusiveMinimum !== null
    ) {
      return constraints.exclusiveMinimum + 0.5;
    }
    if (constraints?.minimum !== undefined && constraints.minimum !== null) {
      return constraints.minimum;
    }
    if (opts.clampToMaximum) {
      if (constraints?.maximum !== undefined && constraints.maximum !== null) {
        return Math.min(constraints.maximum, 0);
      }
      if (
        constraints?.exclusiveMaximum !== undefined &&
        constraints.exclusiveMaximum !== null
      ) {
        return Math.min(constraints.exclusiveMaximum - 0.5, 0);
      }
    }
    if (
      constraints?.multipleOf !== undefined &&
      constraints.multipleOf !== null &&
      constraints.multipleOf > 0
    ) {
      return constraints.multipleOf;
    }
    return opts.defaultNumber;
  }
  if (type === "boolean") {
    return opts.defaultBoolean;
  }
  if (type === "object") {
    return {};
  }
  if (type === "array") {
    return [];
  }
  switch (format) {
    case "date-time":
      return "2026-01-01T00:00:00Z";
    case "date":
      return "2026-01-01";
    case "email":
      return "user@example.com";
    case "uuid":
      return "01950000-0000-7000-8000-000000000001";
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

function mergeVariantSamples(
  contract: ApiDefinitionContract,
  variants: ApiContractTypeRef[],
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): unknown {
  const merged: Record<string, unknown> = {};
  let hasObject = false;
  for (const variant of variants) {
    const val = walkTypeRefSample(contract, variant, visited, depth, opts);
    if (val && typeof val === "object" && !Array.isArray(val)) {
      Object.assign(merged, val);
      hasObject = true;
    }
  }
  if (hasObject) return merged;
  return variants.length > 0
    ? walkTypeRefSample(contract, variants[0], visited, depth, opts)
    : {};
}

function walkPropertySample(
  contract: ApiDefinitionContract,
  prop: ApiContractSchemaProperty,
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): unknown {
  if (prop.example !== undefined) {
    return prop.example;
  }
  if (prop.properties && prop.properties.length > 0) {
    return walkPropertiesSample(
      contract,
      prop.properties,
      visited,
      depth + 1,
      opts,
    );
  }
  if (prop.ref) {
    if (prop.cycle || visited.has(prop.ref)) {
      if (opts.cycleFallback === "null") return null;
      return prop.nullable ? null : {};
    }
    return walkSchemaSample(contract, prop.ref, visited, depth + 1, opts);
  }
  if (prop.items) {
    const itemVal = walkTypeRefSample(
      contract,
      prop.items,
      visited,
      depth + 1,
      opts,
    );
    return itemVal === null ? [] : [itemVal];
  }
  if (prop.type === "array") {
    return [];
  }
  if (prop.additionalProperties) {
    const val = walkTypeRefSample(
      contract,
      prop.additionalProperties,
      visited,
      depth + 1,
      opts,
    );
    return { key: val ?? "value" };
  }
  if (prop.variants && prop.variants.length > 0) {
    if (prop.variantKind === "allOf") {
      return mergeVariantSamples(
        contract,
        prop.variants,
        visited,
        depth + 1,
        opts,
      );
    }
    return walkTypeRefSample(
      contract,
      prop.variants[0],
      visited,
      depth + 1,
      opts,
    );
  }
  return sampleScalar(
    prop.type,
    prop.format,
    prop.enum ?? [],
    prop.constraints,
    opts,
  );
}

function walkPropertiesSample(
  contract: ApiDefinitionContract,
  props: ApiContractSchemaProperty[],
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const list =
    opts.maxPropertiesPerObject !== null
      ? props.slice(0, opts.maxPropertiesPerObject)
      : props;
  for (const prop of list) {
    if (opts.skipDeprecatedProperties && prop.deprecated) continue;
    out[prop.name] = walkPropertySample(contract, prop, visited, depth, opts);
  }
  return out;
}

function walkSchemaSampleValue(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): unknown {
  if (schema.cycle && visited.has(schema.name) && depth > 0) {
    return opts.cycleFallback === "null" ? null : {};
  }
  if (schema.example !== undefined) {
    return schema.example;
  }

  const nextVisited = new Set(visited);
  nextVisited.add(schema.name);

  const rawProps = resolveAllOfProperties(contract, schema, nextVisited);
  const props =
    opts.maxPropertiesPerObject !== null
      ? rawProps.slice(0, opts.maxPropertiesPerObject)
      : rawProps;
  if (props.length > 0) {
    return walkPropertiesSample(contract, props, nextVisited, depth, opts);
  }

  if (schema.variants && schema.variants.length > 0) {
    if (schema.variantKind === "allOf") {
      return mergeVariantSamples(
        contract,
        schema.variants,
        nextVisited,
        depth + 1,
        opts,
      );
    }
    return walkTypeRefSample(
      contract,
      schema.variants[0],
      nextVisited,
      depth + 1,
      opts,
    );
  }
  if (schema.oneOf.length > 0) {
    return walkSchemaSample(
      contract,
      schema.oneOf[0],
      nextVisited,
      depth + 1,
      opts,
    );
  }
  if (schema.anyOf.length > 0) {
    return walkSchemaSample(
      contract,
      schema.anyOf[0],
      nextVisited,
      depth + 1,
      opts,
    );
  }
  if (schema.items) {
    const itemValue = walkTypeRefSample(
      contract,
      schema.items,
      nextVisited,
      depth + 1,
      opts,
    );
    return itemValue === null ? [] : [itemValue];
  }
  if (schema.type === "array") {
    return [];
  }
  if (schema.additionalProperties) {
    const val = walkTypeRefSample(
      contract,
      schema.additionalProperties,
      nextVisited,
      depth + 1,
      opts,
    );
    return { key: val ?? "value" };
  }
  return sampleScalar(
    schema.type,
    schema.format,
    schema.enum ?? [],
    schema.constraints,
    opts,
  );
}

function walkSchemaSample(
  contract: ApiDefinitionContract,
  schemaName: string,
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): unknown {
  if (visited.has(schemaName) || depth >= opts.maxDepth) {
    return opts.cycleFallback === "null" ? null : {};
  }
  const schema = schemaByName(contract, schemaName);
  if (!schema) return {};
  return walkSchemaSampleValue(contract, schema, visited, depth, opts);
}

function walkTypeRefSample(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  visited: Set<string>,
  depth: number,
  opts: NormalizedSampleOptions,
): unknown {
  if (depth >= opts.maxDepth) return null;
  if (typeRef.example !== undefined) {
    return typeRef.example;
  }
  if (typeRef.ref) {
    if (visited.has(typeRef.ref)) {
      return opts.cycleFallback === "null" ? null : {};
    }
    const schema = schemaByName(contract, typeRef.ref);
    if (!schema) return opts.cycleFallback === "null" ? null : {};
    return walkSchemaSampleValue(contract, schema, visited, depth, opts);
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return walkPropertiesSample(
      contract,
      typeRef.properties,
      visited,
      depth,
      opts,
    );
  }
  if (typeRef.variants && typeRef.variants.length > 0) {
    if (typeRef.variantKind === "allOf") {
      return mergeVariantSamples(
        contract,
        typeRef.variants,
        visited,
        depth + 1,
        opts,
      );
    }
    return walkTypeRefSample(
      contract,
      typeRef.variants[0],
      visited,
      depth + 1,
      opts,
    );
  }
  if (typeRef.items) {
    const itemValue = walkTypeRefSample(
      contract,
      typeRef.items,
      visited,
      depth + 1,
      opts,
    );
    return itemValue === null ? [] : [itemValue];
  }
  if (typeRef.additionalProperties) {
    const val = walkTypeRefSample(
      contract,
      typeRef.additionalProperties,
      visited,
      depth + 1,
      opts,
    );
    return { key: val ?? "value" };
  }
  if (typeRef.type === "array") return [];
  if (typeRef.type === "unknown") return null;
  return sampleScalar(
    typeRef.type,
    typeRef.format,
    typeRef.enum ?? [],
    typeRef.constraints,
    opts,
  );
}

export function buildSampleValueForSchema(
  contract: ApiDefinitionContract,
  schemaName: string,
  visited = new Set<string>(),
  depth = 0,
  options?: SampleGenerationOptions,
): unknown {
  return walkSchemaSample(
    contract,
    schemaName,
    visited,
    depth,
    normalizeSampleOptions(options),
  );
}

export function buildSampleValueForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  visited = new Set<string>(),
  depth = 0,
  options?: SampleGenerationOptions,
): unknown {
  return walkTypeRefSample(
    contract,
    typeRef,
    visited,
    depth,
    normalizeSampleOptions(options),
  );
}

export function formatExampleJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function formatExamplePayload(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
}

export interface CoreSampleLabels {
  nativeExample: string;
  schemaNativeExample: string;
  generatedExample: string;
}

export const DEFAULT_ZH_SAMPLE_LABELS: CoreSampleLabels = {
  nativeExample: "规范原生示例",
  schemaNativeExample: "模型原生示例",
  generatedExample: "Schema 生成示例",
};

export interface CoreSampleCandidate {
  id: string;
  label: string;
  sourceKind: "native" | "schema" | "generated";
  summary: string | null;
  description: string | null;
  value: unknown;
}

/**
 * Shared example precedence:
 * 1. `mediaExamples` named OpenAPI examples
 * 2. `mediaExample`
 * 3. `fallbackExample` (requestBody / response level)
 * 4. `typeRef.example` or referenced `schema.example`
 * 5. Deterministic schema-generated fallback (unless `allowGenerated === false`)
 */
export function buildCoreSampleCandidates(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: {
    mediaExample?: unknown;
    mediaExamples?: ApiContractNamedExample[];
    fallbackExample?: unknown;
    allowGenerated?: boolean;
    labels?: Partial<CoreSampleLabels>;
    generation?: SampleGenerationOptions;
  },
): CoreSampleCandidate[] {
  const labels: CoreSampleLabels = {
    ...DEFAULT_ZH_SAMPLE_LABELS,
    ...options?.labels,
  };
  const candidates: CoreSampleCandidate[] = [];
  const named = options?.mediaExamples ?? [];

  for (const entry of named) {
    candidates.push({
      id: `named:${entry.name}`,
      label: entry.summary ? `${entry.name} · ${entry.summary}` : entry.name,
      sourceKind: "native",
      summary: entry.summary ?? null,
      description: entry.description ?? null,
      value: entry.value,
    });
  }

  if (options?.mediaExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:media",
      label: labels.nativeExample,
      sourceKind: "native",
      summary: null,
      description: null,
      value: options.mediaExample,
    });
  }

  if (options?.fallbackExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:carrier",
      label: labels.nativeExample,
      sourceKind: "native",
      summary: null,
      description: null,
      value: options.fallbackExample,
    });
  }

  if (candidates.length === 0) {
    const schema = typeRef.ref ? schemaByName(contract, typeRef.ref) : null;
    if (typeRef.example !== undefined) {
      candidates.push({
        id: "native:typeref",
        label: labels.schemaNativeExample,
        sourceKind: "schema",
        summary: null,
        description: null,
        value: typeRef.example,
      });
    } else if (schema && schema.example !== undefined) {
      candidates.push({
        id: "native:schema",
        label: labels.schemaNativeExample,
        sourceKind: "schema",
        summary: null,
        description: null,
        value: schema.example,
      });
    }
  }

  if (candidates.length === 0 && options?.allowGenerated !== false) {
    const generated = buildSampleValueForTypeRef(
      contract,
      typeRef,
      new Set<string>(),
      0,
      options?.generation,
    );
    if (generated !== null) {
      candidates.push({
        id: "generated",
        label: labels.generatedExample,
        sourceKind: "generated",
        summary: null,
        description: null,
        value: generated,
      });
    }
  }

  return candidates;
}
