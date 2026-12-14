import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  ApiContractNamedExample,
  ApiContractSchema,
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  buildSampleCandidates,
  buildTypeRefFieldTree,
  constraintLabels,
  formatTypeSignature,
  schemaByName,
  schemaForTypeRef,
  typeRefSchemaName,
  type SchemaFieldNode,
  type SchemaFieldVariant,
} from "./apiContract.ts";
import { parseSafeMarkdown, type MarkdownInlineNode } from "./safeMarkdown.ts";
import { Button, ConsoleIcon, toast } from "@docfabric/ui";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { StatusBadge } from "../patterns/index.ts";

/**
 * 安全轻量 Markdown 文本渲染组件：
 * 仅通过 React 节点渲染白名单语法（标题、列表、引用、代码块、行内代码、粗斜体、安全链接），
 * 绝不注入原始 HTML。
 */
export function MarkdownText({
  text,
  compact = false,
  className = "",
}: {
  text: string | null | undefined;
  compact?: boolean;
  className?: string;
}) {
  const blocks = useMemo(() => (text ? parseSafeMarkdown(text) : []), [text]);
  if (blocks.length === 0) return null;

  const baseText = compact
    ? "text-[11px] leading-relaxed"
    : "text-xs leading-relaxed";

  return (
    <div
      className={`space-y-1.5 text-muted-foreground ${baseText} ${className}`.trim()}
    >
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case "heading": {
            const cls =
              block.level <= 2
                ? "font-semibold text-foreground text-xs"
                : "font-medium text-secondary-foreground text-[11px]";
            return (
              <p key={idx} className={cls}>
                {renderInlines(block.inlines, `h-${idx}`)}
              </p>
            );
          }
          case "paragraph":
            return (
              <p key={idx} className="leading-relaxed">
                {block.lines.map((line, lIdx) => (
                  <span key={lIdx}>
                    {lIdx > 0 && <br />}
                    {renderInlines(line, `p-${idx}-${lIdx}`)}
                  </span>
                ))}
              </p>
            );
          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-primary/40 pl-2.5 text-muted-foreground/90"
              >
                {block.lines.map((line, lIdx) => (
                  <p key={lIdx}>{renderInlines(line, `q-${idx}-${lIdx}`)}</p>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={idx} className="list-disc space-y-0.5 pl-4">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>
                    {renderInlines(item, `ul-${idx}-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx} className="list-decimal space-y-0.5 pl-4">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>
                    {renderInlines(item, `ol-${idx}-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            );
          case "code":
            return (
              <pre
                key={idx}
                className="overflow-x-auto rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-[11px] text-foreground"
              >
                <code>{block.code}</code>
              </pre>
            );
        }
      })}
    </div>
  );
}

function renderInlines(
  nodes: MarkdownInlineNode[],
  keyPrefix: string,
): ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.kind) {
      case "text":
        return <span key={key}>{node.text}</span>;
      case "code":
        return (
          <code
            key={key}
            className="rounded border border-border/70 bg-muted/60 px-1 py-0.5 font-mono text-[0.92em] text-secondary-foreground"
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold text-secondary-foreground">
            {renderInlines(node.children, key)}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic">
            {renderInlines(node.children, key)}
          </em>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline decoration-dotted underline-offset-2 hover:text-primary/80"
          >
            {node.label}
          </a>
        );
    }
  });
}

function formatCompactExample(value: unknown): string {
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

interface SchemaStructureViewProps {
  contract: ApiDefinitionContract;
  typeRef: ApiContractTypeRef;
  mediaExample?: unknown;
  mediaExamples?: ApiContractNamedExample[];
  fallbackExample?: unknown;
  onInspectSchema?: (schemaName: string) => void;
  defaultView?: "split" | "tree" | "example";
}

/**
 * 原地展示请求体或响应 Schema 的多层嵌套字段结构、非对象模型细节与原生/生成 JSON 示例。
 * 宽屏容器下支持字段结构与 JSON 示例并排对照，窄容器/抽屉自动堆叠；对循环引用节点保留折断标记。
 */
export function SchemaStructureView({
  contract,
  typeRef,
  mediaExample,
  mediaExamples,
  fallbackExample,
  onInspectSchema,
  defaultView = "split",
}: SchemaStructureViewProps) {
  const [view, setView] = useState<"split" | "tree" | "example">(defaultView);
  const [copied, setCopied] = useState(false);

  const schemaName = typeRefSchemaName(typeRef);
  const schema = useMemo(
    () => schemaForTypeRef(contract, typeRef),
    [contract, typeRef],
  );
  const isArray = typeRef.type === "array" || Boolean(typeRef.items);
  const isMap =
    Boolean(typeRef.additionalProperties) &&
    !(typeRef.properties && typeRef.properties.length > 0) &&
    !isArray;

  const fields = useMemo(
    () => buildTypeRefFieldTree(contract, typeRef),
    [contract, typeRef],
  );

  const candidates = useMemo(
    () =>
      buildSampleCandidates(contract, typeRef, {
        mediaExample,
        mediaExamples,
        fallbackExample,
      }),
    [contract, typeRef, mediaExample, mediaExamples, fallbackExample],
  );

  const [selectedCandidateId, setSelectedCandidateId] = useState<string>(
    candidates[0]?.id ?? "",
  );
  useEffect(() => {
    setSelectedCandidateId(candidates[0]?.id ?? "");
  }, [candidates]);

  const activeCandidate =
    candidates.find((c) => c.id === selectedCandidateId) ??
    candidates[0] ??
    null;
  const sampleJson = activeCandidate?.jsonText ?? null;

  const hasStructuralDetails = Boolean(
    schema ||
    fields.length > 0 ||
    (typeRef.enum && typeRef.enum.length > 0) ||
    constraintLabels(typeRef.constraints).length > 0 ||
    typeRef.items ||
    typeRef.additionalProperties ||
    (typeRef.variants && typeRef.variants.length > 0),
  );

  const copyExample = async () => {
    if (!sampleJson) return;
    try {
      await navigator.clipboard.writeText(sampleJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };

  if (!hasStructuralDetails && !sampleJson) {
    return (
      <p className="text-[11px] text-muted-foreground">
        类型：{formatTypeSignature(typeRef)}
        {typeRef.nullable ? "（可为 null）" : ""}
      </p>
    );
  }

  const effectiveView =
    !hasStructuralDetails && sampleJson
      ? "example"
      : !sampleJson && hasStructuralDetails
        ? "tree"
        : view;

  return (
    <div className="@container space-y-2.5 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[11px] text-muted-foreground">Schema：</span>
          {schemaName && schema ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid={`inspect-schema-${schema.name}`}
              onClick={() => onInspectSchema?.(schema.name)}
              className="h-6 gap-1 px-2 font-mono text-[11px] text-primary"
            >
              {isArray
                ? `array<${schema.name}>`
                : isMap
                  ? `map<string, ${schema.name}>`
                  : schema.name}
              <ConsoleIcon name="open_in_new" size={12} />
            </Button>
          ) : (
            <span className="font-mono text-[11px] text-secondary-foreground">
              {formatTypeSignature(typeRef)}
            </span>
          )}
          {typeRef.nullable && (
            <StatusBadge tone="accent" className="text-[10px]">
              nullable
            </StatusBadge>
          )}
          {schema?.cycle && (
            <StatusBadge tone="accent" className="text-[10px]">
              含循环引用
            </StatusBadge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {hasStructuralDetails && sampleJson && (
            <>
              <Button
                type="button"
                variant={effectiveView === "split" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setView("split")}
                className="h-6 px-2 text-[11px]"
              >
                并排对照
              </Button>
              <Button
                type="button"
                variant={effectiveView === "tree" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setView("tree")}
                className="h-6 px-2 text-[11px]"
              >
                字段结构
              </Button>
              <Button
                type="button"
                variant={effectiveView === "example" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setView("example")}
                className="h-6 px-2 text-[11px]"
              >
                JSON 示例
              </Button>
            </>
          )}
          {sampleJson && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void copyExample()}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <ConsoleIcon name={copied ? "check" : "copy"} size={12} />
              {copied ? "已复制" : "复制示例"}
            </Button>
          )}
        </div>
      </div>

      {(schema?.description || typeRef.description) && (
        <MarkdownText
          text={typeRef.description ?? schema?.description}
          compact
        />
      )}

      <div
        className={
          effectiveView === "split"
            ? "grid grid-cols-1 gap-3 @[660px]:grid-cols-[minmax(0,1.4fr)_minmax(260px,1fr)] @[660px]:items-start"
            : "space-y-2.5"
        }
      >
        {effectiveView !== "example" && hasStructuralDetails && (
          <div className="min-w-0 space-y-2">
            <NonObjectSummaryBlock
              contract={contract}
              schema={schema}
              typeRef={typeRef}
              hasFields={fields.length > 0}
              onInspectSchema={onInspectSchema}
            />
            {fields.length > 0 && (
              <SchemaFieldTree
                contract={contract}
                schemaName={schema?.name}
                fields={fields}
                onInspectSchema={onInspectSchema}
              />
            )}
          </div>
        )}

        {effectiveView !== "tree" && sampleJson && activeCandidate && (
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <StatusBadge
                  tone={activeCandidate.isNative ? "accent" : "neutral"}
                  className="text-[10px]"
                >
                  {activeCandidate.isNative ? "原生示例" : "Schema 生成示例"}
                </StatusBadge>
                {activeCandidate.summary && candidates.length === 1 && (
                  <span className="text-[11px] text-muted-foreground">
                    {activeCandidate.summary}
                  </span>
                )}
              </div>
              {candidates.length > 1 && (
                <div className="w-44">
                  <SelectControl
                    aria-label="选择示例"
                    size="sm"
                    value={activeCandidate.id}
                    onChange={setSelectedCandidateId}
                    options={candidates.map((c) => ({
                      value: c.id,
                      label: c.label,
                    }))}
                  />
                </div>
              )}
            </div>
            {activeCandidate.description && (
              <MarkdownText text={activeCandidate.description} compact />
            )}
            <pre
              tabIndex={0}
              data-testid="schema-sample-json"
              className="max-h-80 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
            >
              <code>{sampleJson}</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 呈现非对象或组合结构元数据（枚举、约束、数组元素类型、字典值类型、联合分支、类型别名）。
 * 不再对非对象模型显示误导性的“未声明属性”提示。
 */
export function NonObjectSummaryBlock({
  contract,
  schema,
  typeRef,
  hasFields,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  schema: ApiContractSchema | null;
  typeRef?: ApiContractTypeRef;
  hasFields: boolean;
  onInspectSchema?: (name: string) => void;
}) {
  const effectiveEnums =
    (typeRef?.enum && typeRef.enum.length > 0 ? typeRef.enum : schema?.enum) ??
    [];
  const effectiveConstraints =
    constraintLabels(typeRef?.constraints).length > 0
      ? constraintLabels(typeRef?.constraints)
      : constraintLabels(schema?.constraints);
  const effectiveItems = typeRef?.items ?? schema?.items ?? null;
  const effectiveAdditional =
    typeRef?.additionalProperties ?? schema?.additionalProperties ?? null;
  const effectiveVariants =
    (typeRef?.variants && typeRef.variants.length > 0
      ? typeRef.variants
      : schema?.variants) ?? [];
  const effectiveVariantKind =
    typeRef?.variantKind ??
    schema?.variantKind ??
    (schema && schema.oneOf.length > 0
      ? "oneOf"
      : schema && schema.anyOf.length > 0
        ? "anyOf"
        : schema && schema.allOf.length > 0
          ? "allOf"
          : null);

  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  useEffect(() => {
    setSelectedVariantIdx(0);
  }, [schema?.name, typeRef]);

  const legacyUnionRefs = useMemo(() => {
    if (!schema || effectiveVariants.length > 0) return [];
    const out: { kind: "oneOf" | "anyOf"; refs: string[] }[] = [];
    if (schema.oneOf.length > 0)
      out.push({ kind: "oneOf", refs: schema.oneOf });
    if (schema.anyOf.length > 0)
      out.push({ kind: "anyOf", refs: schema.anyOf });
    return out;
  }, [schema, effectiveVariants.length]);

  const hasAnyMeta =
    effectiveEnums.length > 0 ||
    effectiveConstraints.length > 0 ||
    Boolean(effectiveItems) ||
    Boolean(effectiveAdditional) ||
    effectiveVariants.length > 0 ||
    legacyUnionRefs.length > 0;

  if (!hasAnyMeta && !hasFields) {
    const resolvedType = typeRef?.type ?? schema?.type ?? "unknown";
    const resolvedFormat = typeRef?.format ?? schema?.format ?? null;
    if (resolvedType === "object") {
      return (
        <p className="rounded-lg border border-border bg-background px-3 py-2 text-[11px] text-muted-foreground">
          空对象模型（未声明固定属性，允许空对象或动态扩展对象）。
        </p>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-[11px]">
        <span className="text-muted-foreground">基础类型定义：</span>
        <span className="font-mono font-medium text-secondary-foreground">
          {resolvedType}
          {resolvedFormat ? `<${resolvedFormat}>` : ""}
        </span>
      </div>
    );
  }

  if (!hasAnyMeta) return null;

  const activeVariant = effectiveVariants[selectedVariantIdx] ?? null;

  return (
    <div className="space-y-2">
      {effectiveEnums.length > 0 && (
        <div className="rounded-lg border border-border bg-background px-3 py-2">
          <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
            枚举可选值（{effectiveEnums.length}）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {effectiveEnums.map((val) => (
              <code
                key={val}
                className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground"
              >
                {val}
              </code>
            ))}
          </div>
        </div>
      )}

      {effectiveConstraints.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            校验约束：
          </span>
          {effectiveConstraints.map((label) => (
            <span
              key={label}
              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-secondary-foreground"
            >
              {label}
            </span>
          ))}
        </div>
      )}

      {effectiveItems && (
        <div className="space-y-1 rounded-lg border border-border bg-background px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-muted-foreground">
              数组元素（items）：
            </span>
            {effectiveItems.ref ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                onClick={() => onInspectSchema?.(effectiveItems.ref!)}
                className="h-auto p-0 font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
              >
                {effectiveItems.ref}
              </Button>
            ) : (
              <span className="font-mono text-secondary-foreground">
                {formatTypeSignature(effectiveItems)}
              </span>
            )}
            {effectiveItems.nullable && (
              <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                null
              </span>
            )}
          </div>
          {effectiveItems.enum && effectiveItems.enum.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {effectiveItems.enum.map((v) => (
                <code
                  key={v}
                  className="rounded border border-border bg-muted/40 px-1 py-0.5 font-mono text-[10px]"
                >
                  {v}
                </code>
              ))}
            </div>
          )}
          {constraintLabels(effectiveItems.constraints).length > 0 && (
            <div className="flex flex-wrap gap-1">
              {constraintLabels(effectiveItems.constraints).map((c) => (
                <span
                  key={c}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                >
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {effectiveAdditional && (
        <div className="space-y-1 rounded-lg border border-border bg-background px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-muted-foreground">
              字典值类型（additionalProperties）：
            </span>
            {effectiveAdditional.ref ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                onClick={() => onInspectSchema?.(effectiveAdditional.ref!)}
                className="h-auto p-0 font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
              >
                {effectiveAdditional.ref}
              </Button>
            ) : (
              <span className="font-mono text-secondary-foreground">
                {formatTypeSignature(effectiveAdditional)}
              </span>
            )}
            {effectiveAdditional.nullable && (
              <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                null
              </span>
            )}
          </div>
          {constraintLabels(effectiveAdditional.constraints).length > 0 && (
            <div className="flex flex-wrap gap-1">
              {constraintLabels(effectiveAdditional.constraints).map((c) => (
                <span
                  key={c}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                >
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {effectiveVariants.length > 0 && (
        <div className="space-y-2 rounded-lg border border-border bg-background p-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono font-medium text-muted-foreground">
              {effectiveVariantKind ?? "variants"}（{effectiveVariants.length}
              个分支）：
            </span>
            {effectiveVariants.map((variant, idx) => (
              <Button
                key={`${variant.ref ?? variant.type}-${idx}`}
                type="button"
                variant={selectedVariantIdx === idx ? "secondary" : "outline"}
                size="xs"
                onClick={() => setSelectedVariantIdx(idx)}
                className="h-6 px-2 font-mono text-[10px]"
              >
                分支 {idx + 1}: {formatTypeSignature(variant)}
              </Button>
            ))}
          </div>
          {activeVariant && (
            <VariantDetailBox
              contract={contract}
              variant={activeVariant}
              onInspectSchema={onInspectSchema}
            />
          )}
        </div>
      )}

      {legacyUnionRefs.map((u) => (
        <div
          key={u.kind}
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px]"
        >
          <span className="font-mono font-medium text-muted-foreground">
            {u.kind}：
          </span>
          {u.refs.map((ref) => (
            <Button
              key={ref}
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onInspectSchema?.(ref)}
              className="h-5 px-1.5 font-mono text-[10px] text-primary"
            >
              {ref}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}

function VariantDetailBox({
  contract,
  variant,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  variant: ApiContractTypeRef;
  onInspectSchema?: (name: string) => void;
}) {
  const variantFields = useMemo(
    () => buildTypeRefFieldTree(contract, variant),
    [contract, variant],
  );
  const vConstraints = constraintLabels(variant.constraints);

  return (
    <div className="space-y-1.5 rounded-lg border border-border/80 bg-muted/20 p-2.5 text-[11px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {variant.ref ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={() => onInspectSchema?.(variant.ref!)}
            className="h-auto p-0 font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
          >
            查看模型 {variant.ref}
          </Button>
        ) : (
          <span className="font-mono text-secondary-foreground">
            {formatTypeSignature(variant)}
          </span>
        )}
        {variant.nullable && (
          <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
            null
          </span>
        )}
      </div>
      {variant.description && (
        <MarkdownText text={variant.description} compact />
      )}
      {variant.enum && variant.enum.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {variant.enum.map((v) => (
            <code
              key={v}
              className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]"
            >
              {v}
            </code>
          ))}
        </div>
      )}
      {vConstraints.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {vConstraints.map((c) => (
            <span
              key={c}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {c}
            </span>
          ))}
        </div>
      )}
      {variantFields.length > 0 && (
        <SchemaFieldTree
          contract={contract}
          schemaName={variant.ref ?? undefined}
          fields={variantFields}
          onInspectSchema={onInspectSchema}
        />
      )}
    </div>
  );
}

const FIELD_TREE_GRID_COLS =
  "grid-cols-1 @[460px]:grid-cols-[minmax(200px,42%)_minmax(0,1fr)] @[680px]:grid-cols-[minmax(250px,38%)_minmax(0,1fr)] @[960px]:grid-cols-[minmax(280px,34%)_minmax(0,1fr)]";

export function SchemaFieldTree({
  contract,
  schemaName,
  fields,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  schemaName?: string;
  fields: SchemaFieldNode[];
  onInspectSchema?: (name: string) => void;
}) {
  const schema = schemaName ? schemaByName(contract, schemaName) : null;
  if (fields.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {schema &&
        !schema.variants?.length &&
        (schema.oneOf.length > 0 || schema.anyOf.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px]">
            <span className="font-mono font-medium text-muted-foreground">
              {schema.oneOf.length > 0 ? "oneOf" : "anyOf"}：
            </span>
            {(schema.oneOf.length > 0 ? schema.oneOf : schema.anyOf).map(
              (ref) => (
                <Button
                  key={ref}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onInspectSchema?.(ref)}
                  className="h-5 px-1.5 font-mono text-[10px] text-primary"
                >
                  {ref}
                </Button>
              ),
            )}
          </div>
        )}
      <div className="@container divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
        <div
          className={`hidden @[460px]:grid ${FIELD_TREE_GRID_COLS} bg-muted/50 text-[11px] font-medium text-muted-foreground`}
        >
          <div className="px-3 py-1.5">字段</div>
          <div className="border-l border-border/50 px-3 py-1.5">
            说明与约束
          </div>
        </div>
        {fields.map((node) => (
          <SchemaFieldRow
            key={node.key}
            node={node}
            depth={0}
            onInspectSchema={onInspectSchema}
          />
        ))}
      </div>
    </div>
  );
}

function SchemaFieldRow({
  node,
  depth,
  onInspectSchema,
}: {
  node: SchemaFieldNode;
  depth: number;
  onInspectSchema?: (name: string) => void;
}) {
  const [expanded, setExpanded] = useState(depth < 1);
  const [showAllEnum, setShowAllEnum] = useState(false);
  const [selectedVariantIdx, setSelectedVariantIdx] = useState<number | null>(
    null,
  );
  const hasChildren = node.children.length > 0;
  const hasVariants = node.variants.length > 0;
  const isExpandable = hasChildren || hasVariants;

  const visibleEnums = showAllEnum
    ? node.enumValues
    : node.enumValues.slice(0, 8);
  const hiddenEnumCount = node.enumValues.length - visibleEnums.length;

  const itemConstraints = node.items
    ? constraintLabels(node.items.constraints)
    : [];
  const itemEnums = node.items?.enum ?? [];
  const effectiveDepth = Math.min(depth, 4);
  const hasRightDetails = Boolean(
    node.description ||
    node.enumValues.length > 0 ||
    node.constraints.length > 0 ||
    itemEnums.length > 0 ||
    itemConstraints.length > 0 ||
    node.example !== undefined ||
    hasVariants ||
    node.unionRefs.length > 0,
  );

  return (
    <div className="text-xs">
      <div className={`grid ${FIELD_TREE_GRID_COLS} hover:bg-muted/30`}>
        <div className="min-w-0 px-3 py-2">
          <div
            className={`flex min-w-0 items-start gap-1.5 ${
              effectiveDepth > 0 ? "border-l border-border/70 pl-2" : ""
            }`}
            style={
              effectiveDepth > 0
                ? { marginLeft: `${10 + (effectiveDepth - 1) * 19}px` }
                : undefined
            }
          >
            {isExpandable ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={expanded}
                aria-label={`${expanded ? "收起" : "展开"} ${node.name} 子字段`}
                onClick={() => setExpanded((prev) => !prev)}
                className="mt-0.5 size-5 shrink-0 p-0 text-muted-foreground"
              >
                <ConsoleIcon
                  name={expanded ? "expand_more" : "chevron_right"}
                  size={14}
                />
              </Button>
            ) : (
              <span className="inline-block w-5 shrink-0" aria-hidden="true" />
            )}
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="inline-flex max-w-full items-baseline gap-0.5 font-mono font-medium text-secondary-foreground">
                <span className="[overflow-wrap:anywhere]">{node.name}</span>
                {node.required && (
                  <span
                    className="shrink-0 font-bold text-destructive"
                    title="必填"
                  >
                    *
                  </span>
                )}
              </span>
              {node.ref ? (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  onClick={() => onInspectSchema?.(node.ref!)}
                  className="h-auto max-w-full shrink whitespace-normal [overflow-wrap:anywhere] p-0 text-left font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
                >
                  {node.type}
                </Button>
              ) : node.itemRef ? (
                <span className="inline-flex max-w-full flex-wrap items-baseline font-mono text-[11px] text-muted-foreground">
                  <span>array&lt;</span>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => onInspectSchema?.(node.itemRef!)}
                    className="h-auto max-w-full shrink whitespace-normal [overflow-wrap:anywhere] p-0 text-left font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
                  >
                    {node.itemRef}
                  </Button>
                  <span>&gt;</span>
                </span>
              ) : node.additionalPropertiesRef ? (
                <span className="inline-flex max-w-full flex-wrap items-baseline font-mono text-[11px] text-muted-foreground">
                  <span>map&lt;string, </span>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() =>
                      onInspectSchema?.(node.additionalPropertiesRef!)
                    }
                    className="h-auto max-w-full shrink whitespace-normal [overflow-wrap:anywhere] p-0 text-left font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
                  >
                    {node.additionalPropertiesRef}
                  </Button>
                  <span>&gt;</span>
                </span>
              ) : (
                <span className="min-w-0 [overflow-wrap:anywhere] font-mono text-[11px] text-muted-foreground">
                  {node.type}
                  {node.format ? `<${node.format}>` : ""}
                </span>
              )}
              {node.nullable && (
                <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                  null
                </span>
              )}
              {node.readOnly && (
                <StatusBadge tone="neutral" className="text-[10px]">
                  只读
                </StatusBadge>
              )}
              {node.writeOnly && (
                <StatusBadge tone="neutral" className="text-[10px]">
                  只写
                </StatusBadge>
              )}
              {node.deprecated && (
                <StatusBadge tone="warning" className="text-[10px]">
                  已弃用
                </StatusBadge>
              )}
              {node.cycleFolded && (
                <StatusBadge tone="accent" className="text-[10px]">
                  循环引用已折叠
                </StatusBadge>
              )}
            </div>
          </div>
        </div>

        <div className="min-w-0 space-y-1 px-3 pb-2 pl-10 text-[11px] text-muted-foreground @[460px]:border-l @[460px]:border-border/50 @[460px]:py-2 @[460px]:pl-3">
          {!hasRightDetails && (
            <span className="text-muted-foreground/50">—</span>
          )}
          {node.description && <MarkdownText text={node.description} compact />}

          {(node.enumValues.length > 0 ||
            node.constraints.length > 0 ||
            itemEnums.length > 0 ||
            itemConstraints.length > 0 ||
            node.example !== undefined) && (
            <div className="flex flex-wrap items-center gap-1">
              {visibleEnums.map((val) => (
                <code
                  key={val}
                  className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground"
                >
                  {val}
                </code>
              ))}
              {hiddenEnumCount > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowAllEnum(true)}
                  className="h-5 px-1.5 text-[10px] text-primary"
                >
                  +{hiddenEnumCount} 项
                </Button>
              )}
              {showAllEnum && node.enumValues.length > 8 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowAllEnum(false)}
                  className="h-5 px-1.5 text-[10px]"
                >
                  收起
                </Button>
              )}
              {node.constraints.map((label) => (
                <span
                  key={label}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]"
                >
                  {label}
                </span>
              ))}
              {itemEnums.map((val) => (
                <code
                  key={`item-${val}`}
                  className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground"
                >
                  item: {val}
                </code>
              ))}
              {itemConstraints.map((label) => (
                <span
                  key={`item-c-${label}`}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]"
                >
                  item {label}
                </span>
              ))}
              {node.example !== undefined && (
                <span className="rounded border border-primary/25 bg-accent/40 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
                  示例: {formatCompactExample(node.example)}
                </span>
              )}
            </div>
          )}

          {hasVariants && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="font-mono text-[10px] text-muted-foreground">
                {node.variantKind ?? "variants"}:
              </span>
              {node.variants.map((v, idx) => (
                <Button
                  key={`${v.label}-${idx}`}
                  type="button"
                  variant={selectedVariantIdx === idx ? "secondary" : "outline"}
                  size="xs"
                  onClick={() => {
                    setExpanded(true);
                    setSelectedVariantIdx((prev) =>
                      prev === idx ? null : idx,
                    );
                  }}
                  className="h-5 px-1.5 font-mono text-[10px] text-primary"
                >
                  {v.label}
                </Button>
              ))}
            </div>
          )}

          {!hasVariants &&
            node.unionRefs.map((u) => (
              <div key={u.kind} className="flex flex-wrap items-center gap-1">
                <span className="font-mono text-[10px]">{u.kind}:</span>
                {u.refs.map((ref) => (
                  <Button
                    key={ref}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onInspectSchema?.(ref)}
                    className="h-5 px-1.5 font-mono text-[10px] text-primary"
                  >
                    {ref}
                  </Button>
                ))}
              </div>
            ))}
        </div>
      </div>

      {hasVariants && expanded && (
        <div
          className="space-y-1.5 border-t border-border/60 bg-muted/15 py-2 pr-3"
          style={{ paddingLeft: `${28 + depth * 18}px` }}
        >
          {(selectedVariantIdx !== null
            ? [node.variants[selectedVariantIdx]].filter(Boolean)
            : node.variants
          ).map((variant, idx) => (
            <FieldVariantPanel
              key={`${variant.label}-${idx}`}
              variant={variant}
              onInspectSchema={onInspectSchema}
            />
          ))}
        </div>
      )}

      {hasChildren && expanded && (
        <div className="divide-y divide-border border-t border-border/60 bg-muted/10">
          {node.children.map((child) => (
            <SchemaFieldRow
              key={child.key}
              node={child}
              depth={depth + 1}
              onInspectSchema={onInspectSchema}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FieldVariantPanel({
  variant,
  onInspectSchema,
}: {
  variant: SchemaFieldVariant;
  onInspectSchema?: (name: string) => void;
}) {
  return (
    <div className="space-y-1 rounded-lg border border-border/70 bg-background p-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-muted-foreground">分支：</span>
        {variant.ref ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={() => onInspectSchema?.(variant.ref!)}
            className="h-auto p-0 font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
          >
            {variant.label}
          </Button>
        ) : (
          <span className="font-mono text-secondary-foreground">
            {variant.label}
          </span>
        )}
        {variant.nullable && (
          <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
            null
          </span>
        )}
        {variant.cycleFolded && (
          <StatusBadge tone="accent" className="text-[10px]">
            循环引用已折叠
          </StatusBadge>
        )}
      </div>
      {variant.description && (
        <MarkdownText text={variant.description} compact />
      )}
      {variant.enumValues.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {variant.enumValues.map((val) => (
            <code
              key={val}
              className="rounded border border-border bg-muted/40 px-1 py-0.5 font-mono text-[10px]"
            >
              {val}
            </code>
          ))}
        </div>
      )}
      {variant.constraints.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {variant.constraints.map((c) => (
            <span
              key={c}
              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {c}
            </span>
          ))}
        </div>
      )}
      {variant.children.length > 0 && (
        <div className="@container divide-y divide-border overflow-hidden rounded border border-border/70 bg-background">
          {variant.children.map((child) => (
            <SchemaFieldRow
              key={child.key}
              node={child}
              depth={0}
              onInspectSchema={onInspectSchema}
            />
          ))}
        </div>
      )}
    </div>
  );
}
