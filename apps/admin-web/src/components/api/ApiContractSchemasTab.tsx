import { useMemo, useState } from "react";
import type {
  ApiContractSchema,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import { ViewNoResults } from "../common/ListStates.tsx";
import {
  type SchemaCategory,
  constraintLabels,
  filterSchemas,
  referencingOperations,
  schemaReferences,
  schemaUsage,
  typeLabel,
} from "./apiContract.ts";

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
    <div className="console-panel flex-1 min-w-0 flex flex-col overflow-hidden lg:flex-row">
      <aside className="lg:w-72 shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--console-line)] bg-[var(--console-canvas)] p-4 space-y-3">
        <label
          className="block text-xs font-medium text-[var(--console-muted)]"
          htmlFor="contract-schema-search"
        >
          搜索数据模型
        </label>
        <input
          id="contract-schema-search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedName(null);
          }}
          placeholder="模型名、描述或属性"
          className="w-full h-8 rounded-lg border border-[var(--console-line)] bg-white px-2 text-xs text-[var(--console-secondary)] placeholder:text-[var(--console-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--console-accent)]/30"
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
              className={`rounded-lg border px-2 py-1.5 text-[11px] transition-colors ${
                category === entry.key
                  ? "bg-brand-600 text-white border-brand-600"
                  : "bg-white text-[var(--console-muted)] border-[var(--console-line)] hover:bg-[var(--console-sidebar)]"
              }`}
            >
              {entry.label}（{categoryCounts[entry.key]}）
            </button>
          ))}
        </div>
        {visible.length === 0 ? (
          <ViewNoResults
            title="没有匹配的模型"
            hint="请调整搜索关键字或模型分类。"
            onReset={() => {
              setQuery("");
              setCategory("all");
              setSelectedName(null);
            }}
          />
        ) : (
          <ul className="space-y-1">
            {visible.map((schema) => (
              <li key={schema.name}>
                <button
                  type="button"
                  onClick={() => setSelectedName(schema.name)}
                  aria-current={
                    active?.name === schema.name ? "true" : undefined
                  }
                  className={`w-full text-left rounded-lg border px-2.5 py-2 transition-colors ${
                    active?.name === schema.name
                      ? "border-brand-200 bg-brand-50/70"
                      : "border-transparent hover:bg-white"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-[var(--console-secondary)]">
                      {schema.name}
                    </span>
                    {schema.cycle && (
                      <span className="shrink-0 rounded-full border border-[var(--console-selection-line)] bg-[var(--console-selected)] px-1.5 py-0.5 text-[10px] text-[var(--console-accent)]">
                        循环
                      </span>
                    )}
                    {schema.deprecated && (
                      <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                        已弃用
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[11px] text-[var(--console-muted)]">
                    {schema.type} · {schema.properties.length} 个属性
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="flex-1 min-w-0 p-5 bg-[var(--console-canvas)]">
        {active ? (
          <SchemaDetail
            contract={contract}
            schema={active}
            onSelectRef={selectRef}
          />
        ) : (
          <p className="text-xs text-[var(--console-muted)]">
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
          <h3 className="text-sm font-semibold text-[var(--console-ink)]">
            {schema.name}
          </h3>
          <span className="rounded-full border border-[var(--console-line)] bg-white px-2 py-0.5 text-[10px] text-[var(--console-muted)]">
            {schema.type}
          </span>
          <span className="rounded-full border border-[var(--console-line)] bg-white px-2 py-0.5 text-[10px] text-[var(--console-muted)]">
            JSON Schema 2020-12
          </span>
          <span className="rounded-full border border-[var(--console-line)] bg-white px-2 py-0.5 text-[10px] text-[var(--console-muted)]">
            OpenAPI {contract.openapiVersion}
          </span>
          <span className="rounded-full border border-[var(--console-line)] bg-[var(--console-sidebar)] px-2 py-0.5 text-[10px] text-[var(--console-muted)]">
            只读契约快照
          </span>
          {schema.deprecated && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700">
              已弃用
            </span>
          )}
        </div>
        {schema.description && (
          <p className="text-xs text-[var(--console-muted)] leading-relaxed">
            {schema.description}
          </p>
        )}
        {schema.cycle && (
          <p className="text-[11px] text-[var(--console-accent)] bg-[var(--console-selected)] border border-[var(--console-selection-line)] rounded-lg px-3 py-2">
            该模型存在循环引用：引用闭环在属性表中折叠显示，不会无限展开。
          </p>
        )}
      </header>

      <section aria-labelledby="schema-properties">
        <h4
          id="schema-properties"
          className="text-xs font-semibold text-[var(--console-muted)] mb-2"
        >
          属性（{schema.properties.length}）
        </h4>
        {schema.properties.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            该模型未声明属性。
          </p>
        ) : (
          <div className="overflow-x-auto console-panel">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
                <tr>
                  <th className="text-left font-medium px-3 py-2">属性名</th>
                  <th className="text-left font-medium px-3 py-2">类型</th>
                  <th className="text-left font-medium px-3 py-2">约束条件</th>
                  <th className="text-left font-medium px-3 py-2">描述说明</th>
                </tr>
              </thead>
              <tbody>
                {schema.properties.map((property) => (
                  <tr
                    key={property.name}
                    className="border-t border-[var(--console-line)] align-top"
                  >
                    <td className="px-3 py-2">
                      <span className="font-medium text-[var(--console-secondary)]">
                        {property.name}
                      </span>
                      {property.required && (
                        <span className="ml-1 text-rose-500" title="必填">
                          *
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {property.ref ? (
                        <button
                          type="button"
                          onClick={() => onSelectRef(property.ref as string)}
                          className="font-mono text-[11px] text-brand-700 underline decoration-dotted underline-offset-2"
                        >
                          {typeLabel(property)}
                        </button>
                      ) : (
                        <span className="font-mono text-[11px] text-[var(--console-secondary)]">
                          {typeLabel(property)}
                        </span>
                      )}
                      {property.cycle && (
                        <span className="ml-1 inline-flex rounded-full border border-[var(--console-selection-line)] bg-[var(--console-selected)] px-1.5 py-0.5 text-[10px] text-[var(--console-accent)]">
                          循环引用已折叠
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {constraintLabels(property).length === 0 ? (
                        <span className="text-[var(--console-muted)]">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {constraintLabels(property).map((label) => (
                            <span
                              key={label}
                              className="rounded-md border border-[var(--console-line)] bg-[var(--console-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--console-muted)]"
                            >
                              {label}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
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
          <h4
            id="schema-composition"
            className="text-xs font-semibold text-[var(--console-muted)]"
          >
            组合模型
          </h4>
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
        <div className="console-panel p-3">
          <h4 className="text-xs font-semibold text-[var(--console-muted)] mb-1">
            引用此模型的接口（{operations.length}）
          </h4>
          {operations.length === 0 ? (
            <p className="text-[11px] text-[var(--console-muted)]">
              没有接口引用该模型。
            </p>
          ) : (
            <ul className="space-y-1">
              {operations.map((operation) => (
                <li
                  key={`${operation.method} ${operation.path}`}
                  className="text-[11px] text-[var(--console-muted)]"
                >
                  {operation.method} {operation.path}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="console-panel p-3">
          <h4 className="text-xs font-semibold text-[var(--console-muted)] mb-1">
            跨模型引用
          </h4>
          <p className="text-[11px] text-[var(--console-muted)]">
            Inbound：
            {references.inbound.length === 0
              ? "无"
              : references.inbound.join("、")}
          </p>
          <p className="text-[11px] text-[var(--console-muted)] mt-1">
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
    <p className="text-[11px] text-[var(--console-muted)]">
      <span className="font-mono text-[var(--console-muted)]">{label}</span>：
      {refs.join("、")}
    </p>
  );
}
