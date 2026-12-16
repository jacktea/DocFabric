import {
  DEFAULT_ZH_CONSTRAINT_FORMATTER,
  formatConstraintLabels,
  type ConstraintFormatter,
} from "./constraints.ts";
import {
  formatInlineExample,
  formatTypeSignature,
  resolveAllOfProperties,
  schemaByName,
  typeLabel,
  unwrapArrayItemInlineProps,
  unwrapArrayItemRef,
} from "./contractGraph.ts";
import type {
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractTypeRef,
  ApiContractVariantKind,
  ApiDefinitionContract,
} from "./types.ts";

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
  path: string;
  depth: number;
  property: ApiContractSchemaProperty;
  name: string;
  label: string;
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
  itemEnums: string[];
  itemConstraints: string[];
  example?: unknown;
  exampleText: string | null;
  ref: string | null;
  refSchemaName: string | null;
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

export interface SchemaTreeOptions {
  maxDepth?: number;
  constraintFormatter?: ConstraintFormatter;
  /** Inherit enum/constraint/variants metadata from target `$ref` schemas. */
  inheritRefMetadata?: boolean;
  /** Optional suffix added to variant item child paths (e.g. `"[]"`). */
  variantItemArraySuffix?: string;
}

interface NormalizedTreeOptions {
  maxDepth: number;
  constraintFormatter: ConstraintFormatter;
  inheritRefMetadata: boolean;
  variantItemArraySuffix: string;
}

function normalizeOptions(
  options: SchemaTreeOptions | undefined,
  defaultMaxDepth: number,
): NormalizedTreeOptions {
  return {
    maxDepth: options?.maxDepth ?? defaultMaxDepth,
    constraintFormatter:
      options?.constraintFormatter ?? DEFAULT_ZH_CONSTRAINT_FORMATTER,
    inheritRefMetadata: options?.inheritRefMetadata ?? false,
    variantItemArraySuffix: options?.variantItemArraySuffix ?? "",
  };
}

function joinSegment(prefix: string, name: string): string {
  return prefix ? `${prefix}.${name}` : name;
}

function buildFieldVariants(
  contract: ApiDefinitionContract,
  rawVariants: ApiContractTypeRef[],
  keyPrefix: string,
  relPrefix: string,
  depth: number,
  ancestors: Set<string>,
  opts: NormalizedTreeOptions,
): SchemaFieldVariant[] {
  return rawVariants.map((variant, index) => {
    const vRef = variant.ref ?? null;
    const vItemRef = unwrapArrayItemRef(variant.items);
    const vApRef = variant.additionalProperties?.ref ?? null;
    const targetRef = vRef ?? vItemRef ?? vApRef;
    const isCycle = Boolean(targetRef && ancestors.has(targetRef));
    const vKeyPrefix = `${keyPrefix}.variant[${index}]`;
    const vRelPrefix = `${relPrefix}.variant[${index}]`;

    let children: SchemaFieldNode[] = [];
    if (!isCycle && depth < opts.maxDepth) {
      if (vRef) {
        children = walkSchemaNodes(
          contract,
          vRef,
          vKeyPrefix,
          vRelPrefix,
          depth + 1,
          ancestors,
          opts,
        );
      } else if (variant.properties && variant.properties.length > 0) {
        children = walkPropertyListNodes(
          contract,
          variant.properties,
          vKeyPrefix,
          vRelPrefix,
          depth + 1,
          ancestors,
          opts,
        );
      } else if (vItemRef) {
        children = walkSchemaNodes(
          contract,
          vItemRef,
          `${vKeyPrefix}${opts.variantItemArraySuffix}`,
          `${vRelPrefix}${opts.variantItemArraySuffix}`,
          depth + 1,
          ancestors,
          opts,
        );
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(variant.items);
        if (inlineItemProps.length > 0) {
          children = walkPropertyListNodes(
            contract,
            inlineItemProps,
            `${vKeyPrefix}${opts.variantItemArraySuffix}`,
            `${vRelPrefix}${opts.variantItemArraySuffix}`,
            depth + 1,
            ancestors,
            opts,
          );
        }
      }
    }

    const refSchema = vRef ? schemaByName(contract, vRef) : null;
    const enumValues =
      variant.enum && variant.enum.length > 0
        ? variant.enum
        : (refSchema?.enum ?? []);
    const directConstraints = formatConstraintLabels(
      variant.constraints,
      opts.constraintFormatter,
    );
    const constraints =
      directConstraints.length > 0
        ? directConstraints
        : formatConstraintLabels(
            refSchema?.constraints,
            opts.constraintFormatter,
          );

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

function walkPropertyListNodes(
  contract: ApiDefinitionContract,
  props: ApiContractSchemaProperty[],
  keyPrefix: string,
  relPrefix: string,
  depth: number,
  ancestors: Set<string>,
  opts: NormalizedTreeOptions,
): SchemaFieldNode[] {
  return props.map((property) => {
    const key = joinSegment(keyPrefix, property.name);
    const relPath = joinSegment(relPrefix, property.name);
    const childRef = property.ref ?? null;
    const itemRef = unwrapArrayItemRef(property.items);
    const apRef = property.additionalProperties?.ref ?? null;
    const expandRef = childRef ?? itemRef ?? apRef;
    const isCycle = Boolean(
      property.cycle || (expandRef && ancestors.has(expandRef)),
    );

    const targetSchema = childRef ? schemaByName(contract, childRef) : null;
    const expandableSchema =
      targetSchema && !isCycle && depth < opts.maxDepth ? targetSchema : null;
    const metadataSchema = opts.inheritRefMetadata
      ? targetSchema
      : expandableSchema;

    const unionRefs: { kind: "oneOf" | "anyOf"; refs: string[] }[] = [];
    if (expandableSchema) {
      if (expandableSchema.oneOf.length > 0) {
        unionRefs.push({ kind: "oneOf", refs: expandableSchema.oneOf });
      }
      if (expandableSchema.anyOf.length > 0) {
        unionRefs.push({ kind: "anyOf", refs: expandableSchema.anyOf });
      }
    }

    let children: SchemaFieldNode[] = [];
    if (!isCycle && depth < opts.maxDepth) {
      if (expandableSchema && childRef) {
        children = walkSchemaNodes(
          contract,
          childRef,
          key,
          relPath,
          depth + 1,
          ancestors,
          opts,
        );
      } else if (property.properties && property.properties.length > 0) {
        children = walkPropertyListNodes(
          contract,
          property.properties,
          key,
          relPath,
          depth + 1,
          ancestors,
          opts,
        );
      } else if (itemRef) {
        children = walkSchemaNodes(
          contract,
          itemRef,
          `${key}[]`,
          `${relPath}[]`,
          depth + 1,
          ancestors,
          opts,
        );
      } else {
        const inlineItemProps = unwrapArrayItemInlineProps(property.items);
        if (inlineItemProps.length > 0) {
          children = walkPropertyListNodes(
            contract,
            inlineItemProps,
            `${key}[]`,
            `${relPath}[]`,
            depth + 1,
            ancestors,
            opts,
          );
        } else if (apRef) {
          children = walkSchemaNodes(
            contract,
            apRef,
            `${key}{}`,
            `${relPath}{}`,
            depth + 1,
            ancestors,
            opts,
          );
        } else if (
          property.additionalProperties?.properties &&
          property.additionalProperties.properties.length > 0
        ) {
          children = walkPropertyListNodes(
            contract,
            property.additionalProperties.properties,
            `${key}{}`,
            `${relPath}{}`,
            depth + 1,
            ancestors,
            opts,
          );
        }
      }
    }

    const enumValues =
      property.enum.length > 0
        ? property.enum
        : opts.inheritRefMetadata
          ? (metadataSchema?.enum ?? [])
          : [];
    const directConstraints = formatConstraintLabels(
      property,
      opts.constraintFormatter,
    );
    const constraints =
      directConstraints.length > 0 || !opts.inheritRefMetadata
        ? directConstraints
        : formatConstraintLabels(
            metadataSchema?.constraints,
            opts.constraintFormatter,
          );

    const rawVariants =
      property.variants && property.variants.length > 0
        ? property.variants
        : metadataSchema?.variants && metadataSchema.variants.length > 0
          ? metadataSchema.variants
          : [];
    const variantKind =
      property.variantKind ?? metadataSchema?.variantKind ?? null;
    const variants =
      rawVariants.length > 0 && depth < opts.maxDepth
        ? buildFieldVariants(
            contract,
            rawVariants,
            key,
            relPath,
            depth,
            ancestors,
            opts,
          )
        : [];

    return {
      key,
      path: relPath,
      depth,
      property,
      name: property.name,
      label: formatTypeSignature(property),
      type: typeLabel(property),
      format: property.format,
      nullable: property.nullable,
      required: property.required,
      readOnly: property.readOnly,
      writeOnly: Boolean(property.writeOnly),
      deprecated: property.deprecated,
      description: property.description,
      enumValues,
      constraints,
      itemEnums: property.items?.enum ?? [],
      itemConstraints: formatConstraintLabels(
        property.items?.constraints,
        opts.constraintFormatter,
      ),
      example: property.example,
      exampleText: formatInlineExample(property.example),
      ref: childRef,
      refSchemaName: expandRef,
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

function walkSchemaNodes(
  contract: ApiDefinitionContract,
  schemaName: string,
  keyPrefix: string,
  relPrefix: string,
  depth: number,
  ancestors: Set<string>,
  opts: NormalizedTreeOptions,
): SchemaFieldNode[] {
  const schema = schemaByName(contract, schemaName);
  if (!schema) return [];
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schemaName);
  const props = resolveAllOfProperties(contract, schema, nextAncestors);
  return walkPropertyListNodes(
    contract,
    props,
    keyPrefix,
    relPrefix,
    depth,
    nextAncestors,
    opts,
  );
}

/** Build the unified tree representation for a named schema. */
export function buildSchemaFieldTree(
  contract: ApiDefinitionContract,
  schemaName: string,
  options?: SchemaTreeOptions,
): SchemaFieldNode[] {
  const opts = normalizeOptions(options, 5);
  return walkSchemaNodes(
    contract,
    schemaName,
    schemaName,
    "",
    0,
    new Set<string>(),
    opts,
  );
}

/** Build the unified tree representation for any inline/ref/array/map TypeRef. */
export function buildTypeRefFieldTree(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: SchemaTreeOptions,
): SchemaFieldNode[] {
  const opts = normalizeOptions(options, 5);
  if (typeRef.ref) {
    return walkSchemaNodes(
      contract,
      typeRef.ref,
      typeRef.ref,
      "",
      0,
      new Set<string>(),
      opts,
    );
  }
  if (typeRef.properties && typeRef.properties.length > 0) {
    return walkPropertyListNodes(
      contract,
      typeRef.properties,
      "inline",
      "",
      0,
      new Set<string>(),
      opts,
    );
  }
  if (typeRef.items) {
    return buildTypeRefFieldTree(contract, typeRef.items, opts);
  }
  if (typeRef.additionalProperties) {
    return buildTypeRefFieldTree(contract, typeRef.additionalProperties, opts);
  }
  return [];
}

/** Flatten a `SchemaFieldNode[]` tree into pre-order table rows. */
export function flattenSchemaFieldTree(
  nodes: readonly SchemaFieldNode[],
): NestedPropertyRow[] {
  const rows: NestedPropertyRow[] = [];
  for (const node of nodes) {
    rows.push({
      property: node.property,
      label: node.label,
      constraints: node.constraints,
      depth: node.depth,
      path: node.path,
      cycleFolded: node.cycleFolded,
      refSchemaName: node.refSchemaName,
      itemRef: node.itemRef,
      additionalPropertiesRef: node.additionalPropertiesRef,
      enumValues: node.enumValues,
      itemEnums: node.itemEnums,
      itemConstraints: node.itemConstraints,
      variantKind: node.variantKind,
      variants: node.variants.map((variant) => ({
        label: variant.label,
        type: variant.type,
        format: variant.format,
        nullable: variant.nullable,
        ref: variant.ref,
        itemRef: variant.itemRef,
        description: variant.description,
        enumValues: variant.enumValues,
        constraints: variant.constraints,
        cycleFolded: variant.cycleFolded,
        nestedRows: flattenSchemaFieldTree(variant.children),
      })),
      exampleText: node.exampleText,
    });
    if (node.children.length > 0) {
      rows.push(...flattenSchemaFieldTree(node.children));
    }
  }
  return rows;
}

export function buildNestedPropertyRows(
  contract: ApiDefinitionContract,
  schema: ApiContractSchema,
  options?: SchemaTreeOptions,
): NestedPropertyRow[] {
  const opts = normalizeOptions(
    {
      inheritRefMetadata: true,
      variantItemArraySuffix: "[]",
      ...options,
    },
    4,
  );
  const tree = walkSchemaNodes(
    contract,
    schema.name,
    schema.name,
    "",
    0,
    new Set<string>(),
    opts,
  );
  return flattenSchemaFieldTree(tree);
}

export function buildTypeRefPropertyRows(
  contract: ApiDefinitionContract,
  typeRef: ApiContractTypeRef,
  options?: SchemaTreeOptions,
): NestedPropertyRow[] {
  const opts = normalizeOptions(
    {
      inheritRefMetadata: true,
      variantItemArraySuffix: "[]",
      ...options,
    },
    4,
  );
  const tree = buildTypeRefFieldTree(contract, typeRef, opts);
  return flattenSchemaFieldTree(tree);
}
