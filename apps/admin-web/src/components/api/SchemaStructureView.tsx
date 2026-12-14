import { useMemo, useState } from "react";
import type {
  ApiContractTypeRef,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  buildSampleJsonText,
  buildSchemaFieldTree,
  schemaByName,
  schemaForTypeRef,
  typeLabel,
  typeRefSchemaName,
  type SchemaFieldNode,
} from "./apiContract.ts";
import { Button, ConsoleIcon, toast } from "@docfabric/ui";
import { StatusBadge } from "../patterns/index.ts";

interface SchemaStructureViewProps {
  contract: ApiDefinitionContract;
  typeRef: ApiContractTypeRef;
  onInspectSchema?: (schemaName: string) => void;
  defaultView?: "tree" | "example";
}

/**
 * 原地展示请求体或响应 Schema 的多层嵌套字段结构与确定性 JSON 示例。
 * 对循环引用节点保留折断标记，避免无限递归。
 */
export function SchemaStructureView({
  contract,
  typeRef,
  onInspectSchema,
  defaultView = "tree",
}: SchemaStructureViewProps) {
  const [view, setView] = useState<"tree" | "example">(defaultView);
  const [copied, setCopied] = useState(false);

  const schemaName = typeRefSchemaName(typeRef);
  const schema = useMemo(
    () => schemaForTypeRef(contract, typeRef),
    [contract, typeRef],
  );
  const isArray = typeRef.type === "array" || Boolean(typeRef.items);
  const fields = useMemo(
    () => (schema ? buildSchemaFieldTree(contract, schema.name) : []),
    [contract, schema],
  );
  const sampleJson = useMemo(
    () => buildSampleJsonText(contract, typeRef),
    [contract, typeRef],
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

  if (!schema && !sampleJson) {
    return (
      <p className="text-[11px] text-muted-foreground">
        类型：{typeLabel(typeRef)}
        {typeRef.nullable ? "（可为 null）" : ""}
      </p>
    );
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3">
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
              {isArray ? `array<${schema.name}>` : schema.name}
              <ConsoleIcon name="open_in_new" size={12} />
            </Button>
          ) : (
            <span className="font-mono text-[11px] text-secondary-foreground">
              {typeLabel(typeRef)}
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

        <div className="flex items-center gap-1">
          {schema && (
            <>
              <Button
                type="button"
                variant={view === "tree" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setView("tree")}
                className="h-6 px-2 text-[11px]"
              >
                字段结构
              </Button>
              <Button
                type="button"
                variant={view === "example" ? "secondary" : "ghost"}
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

      {schema?.description && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {schema.description}
        </p>
      )}

      {schema && view === "tree" ? (
        <SchemaFieldTree
          contract={contract}
          schemaName={schema.name}
          fields={fields}
          onInspectSchema={onInspectSchema}
        />
      ) : (
        sampleJson && (
          <pre
            tabIndex={0}
            className="max-h-72 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
          >
            <code>{sampleJson}</code>
          </pre>
        )
      )}
    </div>
  );
}

function SchemaFieldTree({
  contract,
  schemaName,
  fields,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  schemaName: string;
  fields: SchemaFieldNode[];
  onInspectSchema?: (name: string) => void;
}) {
  const schema = schemaByName(contract, schemaName);
  const hasComposition =
    schema &&
    (schema.oneOf.length > 0 ||
      schema.anyOf.length > 0 ||
      schema.allOf.length > 0);

  if (fields.length === 0 && !hasComposition) {
    return (
      <p className="text-[11px] text-muted-foreground">
        该模型（{schema?.type ?? "unknown"}）未声明对象属性。
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {schema && (schema.oneOf.length > 0 || schema.anyOf.length > 0) && (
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
      {fields.length > 0 && (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
          {fields.map((node) => (
            <SchemaFieldRow
              key={node.key}
              node={node}
              depth={0}
              onInspectSchema={onInspectSchema}
            />
          ))}
        </div>
      )}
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
  const hasChildren = node.children.length > 0;

  return (
    <div className="text-xs">
      <div
        className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2 hover:bg-muted/30"
        style={{ paddingLeft: `${12 + depth * 18}px` }}
      >
        <div className="flex min-w-[180px] flex-wrap items-center gap-1.5">
          {hasChildren ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={expanded}
              aria-label={`${expanded ? "收起" : "展开"} ${node.name} 子字段`}
              onClick={() => setExpanded((prev) => !prev)}
              className="size-5 p-0 text-muted-foreground"
            >
              <ConsoleIcon
                name={expanded ? "expand_more" : "chevron_right"}
                size={14}
              />
            </Button>
          ) : (
            <span className="inline-block w-5 shrink-0" aria-hidden="true" />
          )}
          <span className="font-mono font-medium text-secondary-foreground">
            {node.name}
          </span>
          {node.required && (
            <span className="font-bold text-destructive" title="必填">
              *
            </span>
          )}
          {node.ref ? (
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={() => onInspectSchema?.(node.ref!)}
              className="h-auto p-0 font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2"
            >
              {node.type}
            </Button>
          ) : (
            <span className="font-mono text-[11px] text-muted-foreground">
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

        <div className="min-w-0 flex-1 space-y-1 text-[11px] text-muted-foreground">
          {node.description && (
            <p className="leading-relaxed text-secondary-foreground/90">
              {node.description}
            </p>
          )}
          {(node.enumValues.length > 0 || node.constraints.length > 0) && (
            <div className="flex flex-wrap gap-1">
              {node.enumValues.length > 0 && (
                <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]">
                  枚举: {node.enumValues.join(" | ")}
                </span>
              )}
              {node.constraints.map((label) => (
                <span
                  key={label}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]"
                >
                  {label}
                </span>
              ))}
            </div>
          )}
          {node.unionRefs.map((u) => (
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
