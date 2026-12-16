import type {
  ApiContractConstraints,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractTypeRef,
} from "./types.ts";

export type ConstraintSource =
  | ApiContractSchemaProperty
  | ApiContractTypeRef
  | ApiContractSchema
  | ApiContractConstraints
  | null
  | undefined;

export interface ConstraintFormatter {
  constLabel: (value: string) => string;
  minLength: (value: number) => string;
  maxLength: (value: number) => string;
  minimum: (value: number) => string;
  exclusiveMinimum: (value: number) => string;
  maximum: (value: number) => string;
  exclusiveMaximum: (value: number) => string;
  multipleOf: (value: number) => string;
  minItems: (value: number) => string;
  maxItems: (value: number) => string;
  uniqueItems: () => string;
  pattern: (value: string) => string;
  defaultLabel: (value: string) => string;
}

export const DEFAULT_ZH_CONSTRAINT_FORMATTER: ConstraintFormatter = {
  constLabel: (value) => `常量 ${value}`,
  minLength: (value) => `最短 ${value}`,
  maxLength: (value) => `最长 ${value}`,
  minimum: (value) => `最小 ${value}`,
  exclusiveMinimum: (value) => `> ${value}`,
  maximum: (value) => `最大 ${value}`,
  exclusiveMaximum: (value) => `< ${value}`,
  multipleOf: (value) => `倍数 ${value}`,
  minItems: (value) => `最少元素 ${value}`,
  maxItems: (value) => `最多元素 ${value}`,
  uniqueItems: () => "元素唯一",
  pattern: (value) => `模式 ${value}`,
  defaultLabel: (value) => `默认 ${value}`,
};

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

/** Extract the normalized constraint object from a schema, property, or typeRef. */
export function extractConstraints(
  source: ConstraintSource,
): ApiContractConstraints | undefined {
  if (!source) return undefined;
  if ("constraints" in source) return source.constraints;
  return isConstraintsObject(source) ? source : undefined;
}

/**
 * Format all 13 OpenAPI / JSON Schema validation constraints in the canonical
 * order (`const` through `pattern`, with `default` 13th/last).
 */
export function formatConstraintLabels(
  source: ConstraintSource,
  formatter: ConstraintFormatter = DEFAULT_ZH_CONSTRAINT_FORMATTER,
): string[] {
  const constraints = extractConstraints(source);
  if (!constraints) return [];

  const labels: string[] = [];
  if (constraints.const !== undefined && constraints.const !== null) {
    labels.push(formatter.constLabel(constraints.const));
  }
  if (constraints.minLength !== undefined && constraints.minLength !== null) {
    labels.push(formatter.minLength(constraints.minLength));
  }
  if (constraints.maxLength !== undefined && constraints.maxLength !== null) {
    labels.push(formatter.maxLength(constraints.maxLength));
  }
  if (constraints.minimum !== undefined && constraints.minimum !== null) {
    labels.push(formatter.minimum(constraints.minimum));
  }
  if (
    constraints.exclusiveMinimum !== undefined &&
    constraints.exclusiveMinimum !== null
  ) {
    labels.push(formatter.exclusiveMinimum(constraints.exclusiveMinimum));
  }
  if (constraints.maximum !== undefined && constraints.maximum !== null) {
    labels.push(formatter.maximum(constraints.maximum));
  }
  if (
    constraints.exclusiveMaximum !== undefined &&
    constraints.exclusiveMaximum !== null
  ) {
    labels.push(formatter.exclusiveMaximum(constraints.exclusiveMaximum));
  }
  if (constraints.multipleOf !== undefined && constraints.multipleOf !== null) {
    labels.push(formatter.multipleOf(constraints.multipleOf));
  }
  if (constraints.minItems !== undefined && constraints.minItems !== null) {
    labels.push(formatter.minItems(constraints.minItems));
  }
  if (constraints.maxItems !== undefined && constraints.maxItems !== null) {
    labels.push(formatter.maxItems(constraints.maxItems));
  }
  if (constraints.uniqueItems === true) {
    labels.push(formatter.uniqueItems());
  }
  if (constraints.pattern) {
    labels.push(formatter.pattern(constraints.pattern));
  }
  if (constraints.default !== undefined && constraints.default !== null) {
    labels.push(formatter.defaultLabel(constraints.default));
  }
  return labels;
}
