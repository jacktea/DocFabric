import type {
  ApiContractConstraints,
  ApiContractMediaType,
  ApiContractNamedExample,
  ApiContractOperation,
  ApiContractParameter,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityRequirement,
  ApiContractTypeRef,
  ApiContractVariantKind,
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

export type TypeLike =
  ApiContractTypeRef | ApiContractSchemaProperty | ApiContractSchema;

/**
 * 读取模型/属性的显示类型。3.1 的 null 已由后端归一化为 nullable，
 * 类型字符串里永远不出现 "null"。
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

/** 返回带 format 修饰的类型签名（例如 string<uuid>）。 */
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

/** 提取全部 OpenAPI / JSON Schema 校验约束标签（兼容缺省可选字段）。 */
export function constraintLabels(
  source:
    | ApiContractSchemaProperty
    | ApiContractTypeRef
    | ApiContractSchema
    | ApiContractConstraints
    | null
    | undefined,
): string[] {
  if (!source) return [];
  const constraints =
    "constraints" in source
      ? source.constraints
      : isConstraintsObject(source)
        ? source
        : undefined;
  if (!constraints) return [];

  const labels: string[] = [];
  if (constraints.const !== undefined && constraints.const !== null) {
    labels.push(`常量 ${constraints.const}`);
  }
  if (constraints.default !== undefined && constraints.default !== null) {
    labels.push(`默认 ${constraints.default}`);
  }
  if (constraints.minLength !== undefined && constraints.minLength !== null) {
    labels.push(`最短 ${constraints.minLength}`);
  }
  if (constraints.maxLength !== undefined && constraints.maxLength !== null) {
    labels.push(`最长 ${constraints.maxLength}`);
  }
  if (constraints.minimum !== undefined && constraints.minimum !== null) {
    labels.push(`最小 ${constraints.minimum}`);
  }
  if (
    constraints.exclusiveMinimum !== undefined &&
    constraints.exclusiveMinimum !== null
  ) {
    labels.push(`> ${constraints.exclusiveMinimum}`);
  }
  if (constraints.maximum !== undefined && constraints.maximum !== null) {
    labels.push(`最大 ${constraints.maximum}`);
  }
  if (
    constraints.exclusiveMaximum !== undefined &&
    constraints.exclusiveMaximum !== null
  ) {
    labels.push(`< ${constraints.exclusiveMaximum}`);
  }
  if (constraints.multipleOf !== undefined && constraints.multipleOf !== null) {
    labels.push(`倍数 ${constraints.multipleOf}`);
  }
  if (constraints.minItems !== undefined && constraints.minItems !== null) {
    labels.push(`最少元素 ${constraints.minItems}`);
  }
  if (constraints.maxItems !== undefined && constraints.maxItems !== null) {
    labels.push(`最多元素 ${constraints.maxItems}`);
  }
  if (constraints.uniqueItems === true) {
    labels.push("元素唯一");
  }
  if (constraints.pattern) {
    labels.push(`模式 ${constraints.pattern}`);
  }
  return labels;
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
  const name = typeRefSchemaName(typeRef);
  return name ? schemaByName(contract, name) : null;
}

export function typeRefSchemaName(typeRef: ApiContractTypeRef): string | null {
  if (typeRef.ref) return typeRef.ref;
  let current = typeRef.items;
  let guard = 0;
  while (current && guard < 8) {
    if (current.ref) return current.ref;
    current = current.items;
    guard += 1;
  }
  if (typeRef.additionalProperties?.ref) {
    return typeRef.additionalProperties.ref;
  }
  return null;
}

/** 将 ApiContractSchema 转为等效 TypeRef，供 SchemaStructureView 与嵌套检查复用。 */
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

export interface SchemaFieldVariant {
  label: string;
  type: string;
  format: string | null;
  nullable: boolean;
  ref: string | null;
  itemRef: string | null;
  description: string | null;
  enumValues: string[];
  constraints: string[];
  items: ApiContractTypeRef | null;
  additionalProperties: ApiContractTypeRef | null;
  children: SchemaFieldNode[];
  cycleFolded: boolean;
}

export interface SchemaFieldNode {
  key: string;
  name: string;
  type: string;
  format: string | null;
  nullable: boolean;
  required: boolean;
  readOnly: boolean;
  writeOnly: boolean;
  deprecated: boolean;
  description: string | null;
  enumValues: string[];
  constraints: string[];
  example?: unknown;
  ref: string | null;
  itemRef: string | null;
  items: ApiContractTypeRef | null;
  additionalProperties: ApiContractTypeRef | null;
  additionalPropertiesRef: string | null;
  variantKind: ApiContractVariantKind | null;
  variants: SchemaFieldVariant[];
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

function buildFieldVariants(
  contract: ApiDefinitionContract,
  rawVariants: ApiContractTypeRef[],
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  maxDepth: number,
): SchemaFieldVariant[] {
  return rawVariants.map((variant, index) => {
    const vRef = variant.ref ?? null;
    const vItemRef = unwrapArrayItemRef(variant.items);
    const vApRef = variant.additionalProperties?.ref ?? null;
    const targetRef = vRef ?? vItemRef ?? vApRef;
    const isCycle = Boolean(targetRef && ancestors.has(targetRef));
    const vPrefix = `${prefix}.variant[${index}]`;

    let children: SchemaFieldNode[] = [];
    if (!isCycle && depth < maxDepth) {
      if (vRef) {
        children = walkSchemaFields(
          contract,
          vRef,
          vPrefix,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else if (variant.properties && variant.properties.length > 0) {
        children = walkPropertyList(
          contract,
          variant.properties,
          vPrefix,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else if (vItemRef) {
        children = walkSchemaFields(
          contract,
          vItemRef,
          vPrefix,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(variant.items);
        if (inlineItemProps.length > 0) {
          children = walkPropertyList(
            contract,
            inlineItemProps,
            vPrefix,
            depth + 1,
            ancestors,
            maxDepth,
          );
        }
      }
    }

    const refSchema = vRef ? schemaByName(contract, vRef) : null;
    const enumValues =
      variant.enum && variant.enum.length > 0
        ? variant.enum
        : (refSchema?.enum ?? []);
    const constraints =
      constraintLabels(variant.constraints).length > 0
        ? constraintLabels(variant.constraints)
        : constraintLabels(refSchema?.constraints);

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
      items: variant.items ?? null,
      additionalProperties: variant.additionalProperties ?? null,
      children,
      cycleFolded: isCycle,
    };
  });
}

function walkPropertyList(
  contract: ApiDefinitionContract,
  props: ApiContractSchemaProperty[],
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  maxDepth: number,
): SchemaFieldNode[] {
  return props.map((property) => {
    const key = `${prefix}.${property.name}`;
    const childRef = property.ref ?? null;
    const itemRef = unwrapArrayItemRef(property.items);
    const apRef = property.additionalProperties?.ref ?? null;
    const expandRef = childRef ?? itemRef ?? apRef;
    const isCycle = Boolean(
      property.cycle || (expandRef && ancestors.has(expandRef)),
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

    let children: SchemaFieldNode[] = [];
    if (!isCycle && depth < maxDepth) {
      if (childRef) {
        children = walkSchemaFields(
          contract,
          childRef,
          key,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else if (property.properties && property.properties.length > 0) {
        children = walkPropertyList(
          contract,
          property.properties,
          key,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else if (itemRef) {
        children = walkSchemaFields(
          contract,
          itemRef,
          `${key}[]`,
          depth + 1,
          ancestors,
          maxDepth,
        );
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(property.items);
        if (inlineItemProps.length > 0) {
          children = walkPropertyList(
            contract,
            inlineItemProps,
            `${key}[]`,
            depth + 1,
            ancestors,
            maxDepth,
          );
        } else if (apRef) {
          children = walkSchemaFields(
            contract,
            apRef,
            `${key}{}`,
            depth + 1,
            ancestors,
            maxDepth,
          );
        } else if (
          property.additionalProperties?.properties &&
          property.additionalProperties.properties.length > 0
        ) {
          children = walkPropertyList(
            contract,
            property.additionalProperties.properties,
            `${key}{}`,
            depth + 1,
            ancestors,
            maxDepth,
          );
        }
      }
    }

    const rawVariants =
      property.variants && property.variants.length > 0
        ? property.variants
        : childSchema?.variants && childSchema.variants.length > 0
          ? childSchema.variants
          : [];
    const variantKind =
      property.variantKind ?? childSchema?.variantKind ?? null;
    const variants =
      rawVariants.length > 0 && depth < maxDepth
        ? buildFieldVariants(
            contract,
            rawVariants,
            key,
            depth,
            ancestors,
            maxDepth,
          )
        : [];

    return {
      key,
      name: property.name,
      type: typeLabel(property),
      format: property.format,
      nullable: property.nullable,
      required: property.required,
      readOnly: property.readOnly,
      writeOnly: Boolean(property.writeOnly),
      deprecated: property.deprecated,
      description: property.description,
      enumValues: property.enum ?? [],
      constraints: constraintLabels(property),
      example: property.example,
      ref: childRef,
      itemRef,
      items: property.items ?? null,
      additionalProperties: property.additionalProperties ?? null,
      additionalPropertiesRef: apRef,
      variantKind,
      variants,
      cycleFolded: isCycle,
      children,
      unionRefs,
    };
  });
}

function walkSchemaFields(
  contract: ApiDefinitionContract,
  schemaName: string,
  prefix: string,
  depth: number,
  ancestors: Set<string>,
  maxDepth: number,
): SchemaFieldNode[] {
  const schema = schemaByName(contract, schemaName);
  if (!schema) return [];
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schemaName);
  const props = resolveSchemaProperties(contract, schema, nextAncestors);
  return walkPropertyList(
    contract,
    props,
    prefix,
    depth,
    nextAncestors,
    maxDepth,
  );
}

export function buildSchemaFieldTree(
  contract: ApiDefinitionContract,
  schemaName: string,
  maxDepth = 5,
): SchemaFieldNode[] {
  return walkSchemaFields(
    contract,
    schemaName,
    schemaName,
    0,
    new Set<string>(),
    maxDepth,
  );
}

/** 为任意 TypeRef（命名引用、内联对象、数组元素、字典值）构建字段树。 */
export function buildTypeRefFieldTree(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  maxDepth = 5,
): SchemaFieldNode[] {
  if (typeRef.ref) {
    return buildSchemaFieldTree(contract, typeRef.ref, maxDepth);
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return walkPropertyList(
      contract,
      typeRef.properties,
      "inline",
      0,
      new Set<string>(),
      maxDepth,
    );
  }
  if (typeRef.items) {
    return buildTypeRefFieldTree(contract, typeRef.items, maxDepth);
  }
  if (typeRef.additionalProperties) {
    return buildTypeRefFieldTree(
      contract,
      typeRef.additionalProperties,
      maxDepth,
    );
  }
  return [];
}

const MAX_SAMPLE_DEPTH = 5;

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

function sampleScalar(
  type: string,
  format: string | null,
  enumValues: string[],
  constraints?: ApiContractConstraints | null,
): unknown {
  if (constraints?.const !== undefined && constraints.const !== null) {
    return coerceSampleString(type, constraints.const);
  }
  if (constraints?.default !== undefined && constraints.default !== null) {
    if (constraints.default !== "") {
      return coerceSampleString(type, constraints.default);
    }
  }
  if (enumValues.length > 0) {
    return coerceSampleString(type, enumValues[0]);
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
    if (
      constraints?.multipleOf !== undefined &&
      constraints.multipleOf !== null &&
      constraints.multipleOf > 0
    ) {
      return Math.ceil(constraints.multipleOf);
    }
    return 1;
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
    if (
      constraints?.multipleOf !== undefined &&
      constraints.multipleOf !== null &&
      constraints.multipleOf > 0
    ) {
      return constraints.multipleOf;
    }
    return 1.0;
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

function buildSampleFromProperty(
  contract: ApiDefinitionContract,
  prop: ApiContractSchemaProperty,
  visited: Set<string>,
  depth: number,
): unknown {
  if (prop.example !== undefined) {
    return prop.example;
  }
  if (prop.ref) {
    if (prop.cycle || visited.has(prop.ref)) {
      return prop.nullable ? null : {};
    }
    return buildSampleValueForSchema(contract, prop.ref, visited, depth + 1);
  }
  if (prop.items) {
    const itemVal = buildSampleValueForTypeRef(
      contract,
      prop.items,
      visited,
      depth + 1,
    );
    return itemVal === null ? [] : [itemVal];
  }
  if (prop.type === "array") {
    return [];
  }
  if (prop.properties && prop.properties.length > 0) {
    return buildSampleFromProperties(
      contract,
      prop.properties,
      visited,
      depth + 1,
    );
  }
  if (prop.additionalProperties) {
    const val = buildSampleValueForTypeRef(
      contract,
      prop.additionalProperties,
      visited,
      depth + 1,
    );
    return { key: val ?? "value" };
  }
  if (prop.variants && prop.variants.length > 0) {
    if (prop.variantKind === "allOf") {
      return mergeVariantSamples(contract, prop.variants, visited, depth + 1);
    }
    return buildSampleValueForTypeRef(
      contract,
      prop.variants[0],
      visited,
      depth + 1,
    );
  }
  return sampleScalar(
    prop.type,
    prop.format,
    prop.enum ?? [],
    prop.constraints,
  );
}

function buildSampleFromProperties(
  contract: ApiDefinitionContract,
  props: ApiContractSchemaProperty[],
  visited: Set<string>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const prop of props) {
    out[prop.name] = buildSampleFromProperty(contract, prop, visited, depth);
  }
  return out;
}

function mergeVariantSamples(
  contract: ApiDefinitionContract,
  variants: ApiContractTypeRef[],
  visited: Set<string>,
  depth: number,
): unknown {
  const merged: Record<string, unknown> = {};
  let hasObject = false;
  for (const v of variants) {
    const val = buildSampleValueForTypeRef(contract, v, visited, depth);
    if (val && typeof val === "object" && !Array.isArray(val)) {
      Object.assign(merged, val);
      hasObject = true;
    }
  }
  if (hasObject) return merged;
  return variants.length > 0
    ? buildSampleValueForTypeRef(contract, variants[0], visited, depth)
    : {};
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
  if (schema.example !== undefined) {
    return schema.example;
  }

  const nextVisited = new Set(visited);
  nextVisited.add(schemaName);

  const props = resolveSchemaProperties(contract, schema, nextVisited);
  if (props.length > 0) {
    return buildSampleFromProperties(contract, props, nextVisited, depth);
  }

  if (schema.variants && schema.variants.length > 0) {
    if (schema.variantKind === "allOf") {
      return mergeVariantSamples(
        contract,
        schema.variants,
        nextVisited,
        depth + 1,
      );
    }
    return buildSampleValueForTypeRef(
      contract,
      schema.variants[0],
      nextVisited,
      depth + 1,
    );
  }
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
  if (schema.items) {
    const itemValue = buildSampleValueForTypeRef(
      contract,
      schema.items,
      nextVisited,
      depth + 1,
    );
    return itemValue === null ? [] : [itemValue];
  }
  if (schema.type === "array") {
    return [];
  }
  if (schema.additionalProperties) {
    const val = buildSampleValueForTypeRef(
      contract,
      schema.additionalProperties,
      nextVisited,
      depth + 1,
    );
    return { key: val ?? "value" };
  }
  return sampleScalar(
    schema.type,
    schema.format,
    schema.enum ?? [],
    schema.constraints,
  );
}

export function buildSampleValueForTypeRef(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (depth >= MAX_SAMPLE_DEPTH) return null;
  if (typeRef.example !== undefined) {
    return typeRef.example;
  }
  if (typeRef.ref) {
    return buildSampleValueForSchema(contract, typeRef.ref, visited, depth);
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return buildSampleFromProperties(
      contract,
      typeRef.properties,
      visited,
      depth,
    );
  }
  if (typeRef.variants && typeRef.variants.length > 0) {
    if (typeRef.variantKind === "allOf") {
      return mergeVariantSamples(
        contract,
        typeRef.variants,
        visited,
        depth + 1,
      );
    }
    return buildSampleValueForTypeRef(
      contract,
      typeRef.variants[0],
      visited,
      depth + 1,
    );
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
  if (typeRef.additionalProperties) {
    const val = buildSampleValueForTypeRef(
      contract,
      typeRef.additionalProperties,
      visited,
      depth + 1,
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
  );
}

export function formatExampleJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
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

/**
 * 按优先级构造示例列表：
 * 1. MediaType.examples 命名示例（支持多示例切换）
 * 2. MediaType.example 或 RequestBody/Response 级 example
 * 3. TypeRef / Schema 原生 example
 * 4. 缺失原生示例时回退到基于 enum/items/constraints/variants 生成的确定性示例
 */
export function buildSampleCandidates(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: {
    mediaExample?: unknown;
    mediaExamples?: ApiContractNamedExample[];
    fallbackExample?: unknown;
  },
): SampleCandidate[] {
  const candidates: SampleCandidate[] = [];
  const named = options?.mediaExamples ?? [];

  for (const entry of named) {
    candidates.push({
      id: `named:${entry.name}`,
      label: entry.summary ? `${entry.name} · ${entry.summary}` : entry.name,
      summary: entry.summary ?? null,
      description: entry.description ?? null,
      isNative: true,
      value: entry.value,
      jsonText: formatExampleJson(entry.value),
    });
  }

  if (options?.mediaExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:media",
      label: "规范原生示例",
      summary: null,
      description: null,
      isNative: true,
      value: options.mediaExample,
      jsonText: formatExampleJson(options.mediaExample),
    });
  }

  if (options?.fallbackExample !== undefined && candidates.length === 0) {
    candidates.push({
      id: "native:carrier",
      label: "规范原生示例",
      summary: null,
      description: null,
      isNative: true,
      value: options.fallbackExample,
      jsonText: formatExampleJson(options.fallbackExample),
    });
  }

  if (candidates.length === 0) {
    const schema = typeRef.ref ? schemaByName(contract, typeRef.ref) : null;
    if (typeRef.example !== undefined) {
      candidates.push({
        id: "native:typeref",
        label: "模型原生示例",
        summary: null,
        description: null,
        isNative: true,
        value: typeRef.example,
        jsonText: formatExampleJson(typeRef.example),
      });
    } else if (schema && schema.example !== undefined) {
      candidates.push({
        id: "native:schema",
        label: "模型原生示例",
        summary: null,
        description: null,
        isNative: true,
        value: schema.example,
        jsonText: formatExampleJson(schema.example),
      });
    }
  }

  if (candidates.length === 0) {
    const generated = buildSampleValueForTypeRef(contract, typeRef);
    if (generated !== null) {
      candidates.push({
        id: "generated",
        label: "Schema 生成示例",
        summary: null,
        description: null,
        isNative: false,
        value: generated,
        jsonText: formatExampleJson(generated),
      });
    }
  }

  return candidates;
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
  return 0;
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
  return [];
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
  if (val === undefined) return null;
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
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
