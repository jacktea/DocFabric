import { useMemo, useState } from "react";
import type {
  ApiContractSchema,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  type SchemaCategory,
  constraintLabels,
  filterSchemas,
  referencingOperations,
  schemaReferences,
  schemaUsage,
  typeLabel,
} from "./apiContract.ts";
import { AsyncState, StatusBadge } from "../patterns/index.ts";
import { Input } from "@docfabric/ui";
import { TypePill } from "./ApiContractOperationsTab.tsx";

const CATEGORY_LABELS: { key: SchemaCategory; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "entity", label: "核心实体" },
  { key: "request", label: "请求" },
  { key: "response", label: "响应" },
];

/** P6-T004 数据模型阅读：过滤、属性表、引用关系与循环折叠。 */
export function ApiContractSchemasTab({
  contract,
}: {
  contract: ApiDefinitionContract;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SchemaCategory>("all");
  const [selectedName, setSelectedName] = useState<string | null>(null);

  const usage = useMemo(() => schemaUsage(contract), [contract]);
  const categoryCounts = useMemo(() => {
    const counts = {
      all: contract.schemas.length,
      entity: 0,
      request: 0,
      response: 0,
    };
    for (const schema of contract.schemas) {
      const entry = usage.get(schema.name);
      if (!entry) {
        continue;
      }
      if (entry.request && entry.response) {
        counts.entity += 1;
      } else if (entry.request) {
        counts.request += 1;
      } else if (entry.response) {
        counts.response += 1;
      }
    }
    return counts;
  }, [contract, usage]);

  const visible = useMemo(
    () => filterSchemas(contract, query, category),
    [contract, query, category],
  );
  const active =
    visible.find((schema) => schema.name === selectedName) ??
    visible[0] ??
    null;

  const selectRef = (ref: string) => {
    setCategory("all");
    setQuery("");
    setSelectedName(ref);
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface xl:flex-row">
      <aside
        aria-label="数据模型列表与筛选"
        className="flex shrink-0 flex-col border-b border-border bg-muted/30 xl:w-72 xl:border-b-0 xl:border-r"
      >
        <div className="space-y-2.5 border-b border-border p-3.5">
          <label
            className="block text-xs font-medium text-muted-foreground"
            htmlFor="contract-schema-search"
          >
            搜索数据模型
          </label>
          <Input
            id="contract-schema-search"
            size="sm"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedName(null);
            }}
            placeholder="模型名、描述或属性"
          />
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_LABELS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                aria-pressed={category === entry.key}
                onClick={() => {
                  setCategory(entry.key);
                  setSelectedName(null);
                }}
                className={`rounded-lg border px-2 py-1 text-[11px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  category === entry.key
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-muted/60"
                }`}
              >
                {entry.label}（{categoryCounts[entry.key]}）
              </button>
            ))}
          </div>
        </div>
        <div className="p-2">
          {visible.length === 0 ? (
            <AsyncState
              state="no-results"
              title="没有匹配的模型"
              description="请调整搜索关键字或模型分类。"
              primaryAction={{
                label: "清除筛选条件",
                onClick: () => {
                  setQuery("");
                  setCategory("all");
                  setSelectedName(null);
                },
              }}
            />
          ) : (
            <ul className="space-y-1">
              {visible.map((schema) => {
                const isActive = active?.name === schema.name;
                return (
                  <li key={schema.name}>
                    <button
                      type="button"
                      onClick={() => setSelectedName(schema.name)}
                      aria-current={isActive ? "true" : undefined}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        isActive
                          ? "border-primary/30 bg-accent"
                          : "border-transparent hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`truncate text-xs font-medium ${
                            isActive
                              ? "text-accent-foreground"
                              : "text-secondary-foreground"
                          }`}
                        >
                          {schema.name}
                        </span>
                        {schema.cycle && (
                          <StatusBadge
                            tone="accent"
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                          >
                            循环
                          </StatusBadge>
                        )}
                        {schema.deprecated && (
                          <StatusBadge
                            tone="warning"
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                          >
                            已弃用
                          </StatusBadge>
                        )}
                      </span>
                      <span
                        className={`block truncate text-[11px] ${
                          isActive
                            ? "text-secondary-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {schema.type} · {schema.properties.length} 个属性
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
      <div data-testid="api-schema-detail" className="min-w-0 flex-1 p-5">
        {active ? (
          <SchemaDetail
            contract={contract}
            schema={active}
            onSelectRef={selectRef}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            选择左侧数据模型查看属性与引用。
          </p>
        )}
      </div>
    </div>
  );
}

function SchemaDetail({
  contract,
  schema,
  onSelectRef,
}: {
  contract: ApiDefinitionContract;
  schema: ApiContractSchema;
  onSelectRef: (name: string) => void;
}) {
  const references = schemaReferences(contract, schema.name);
  const operations = referencingOperations(contract, schema.name);
  return (
    <article className="space-y-5">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">
            {schema.name}
          </h2>
          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
            {schema.type}
          </span>
          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
            JSON Schema 2020-12
          </span>
          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
            OpenAPI {contract.openapiVersion}
          </span>
          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
            只读契约快照
          </span>
          {schema.deprecated && (
            <StatusBadge
              tone="warning"
              className="rounded-full px-2 py-0.5 text-[10px]"
            >
              已弃用
            </StatusBadge>
          )}
        </div>
        {schema.description && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {schema.description}
          </p>
        )}
        {schema.cycle && (
          <p className="rounded-lg border border-primary/30 bg-accent px-3 py-2 text-[11px] text-primary">
            该模型存在循环引用：引用闭环在属性表中折叠显示，不会无限展开。
          </p>
        )}
      </header>

      <section aria-labelledby="schema-properties">
        <h3
          id="schema-properties"
          className="mb-2 text-xs font-semibold text-muted-foreground"
        >
          属性（{schema.properties.length}）
        </h3>
        {schema.properties.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            该模型未声明属性。
          </p>
        ) : (
          <div
            tabIndex={0}
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          >
            <table className="min-w-full text-xs">
              <thead className="bg-muted/60 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">属性名</th>
                  <th className="px-3 py-2 text-left font-medium">类型</th>
                  <th className="px-3 py-2 text-left font-medium">约束条件</th>
                  <th className="px-3 py-2 text-left font-medium">描述说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border align-top">
                {schema.properties.map((property) => (
                  <tr key={property.name}>
                    <td className="px-3 py-2">
                      <span className="font-medium text-secondary-foreground">
                        {property.name}
                      </span>
                      {property.required && (
                        <span className="ml-1 text-destructive" title="必填">
                          *
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {property.ref ? (
                        <button
                          type="button"
                          onClick={() => onSelectRef(property.ref as string)}
                          className="font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {typeLabel(property)}
                          {property.nullable && (
                            <span className="ml-1 rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                              null
                            </span>
                          )}
                        </button>
                      ) : (
                        <TypePill
                          type={typeLabel(property)}
                          nullable={property.nullable}
                        />
                      )}
                      {property.cycle && (
                        <StatusBadge
                          tone="accent"
                          className="ml-1 rounded-full px-1.5 py-0.5 text-[10px]"
                        >
                          循环引用已折叠
                        </StatusBadge>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {constraintLabels(property).length === 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {constraintLabels(property).map((label) => (
                            <span
                              key={label}
                              className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                            >
                              {label}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {property.description ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(schema.allOf.length > 0 ||
        schema.oneOf.length > 0 ||
        schema.anyOf.length > 0) && (
        <section aria-labelledby="schema-composition" className="space-y-1">
          <h3
            id="schema-composition"
            className="text-xs font-semibold text-muted-foreground"
          >
            组合模型
          </h3>
          {schema.allOf.length > 0 && (
            <CompositionRow label="allOf" refs={schema.allOf} />
          )}
          {schema.oneOf.length > 0 && (
            <CompositionRow label="oneOf" refs={schema.oneOf} />
          )}
          {schema.anyOf.length > 0 && (
            <CompositionRow label="anyOf" refs={schema.anyOf} />
          )}
        </section>
      )}

      <section className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-border p-3">
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
            引用此模型的接口（{operations.length}）
          </h3>
          {operations.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              没有接口引用该模型。
            </p>
          ) : (
            <ul className="space-y-1">
              {operations.map((operation) => (
                <li
                  key={`${operation.method} ${operation.path}`}
                  className="text-[11px] text-muted-foreground"
                >
                  {operation.method} {operation.path}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-xl border border-border p-3">
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
            跨模型引用
          </h3>
          <p className="text-[11px] text-muted-foreground">
            Inbound：
            {references.inbound.length === 0
              ? "无"
              : references.inbound.join("、")}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Outbound：
            {references.outbound.length === 0
              ? "无"
              : references.outbound.join("、")}
          </p>
        </div>
      </section>
    </article>
  );
}

function CompositionRow({ label, refs }: { label: string; refs: string[] }) {
  return (
    <p className="text-[11px] text-muted-foreground">
      <span className="font-mono">{label}</span>：{refs.join("、")}
    </p>
  );
}
