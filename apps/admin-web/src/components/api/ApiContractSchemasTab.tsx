import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiContractSchema,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  type SchemaCategory,
  buildSampleCandidates,
  buildSchemaFieldTree,
  buildTypeRefFieldTree,
  filterSchemas,
  formatTypeSignature,
  operationKey,
  referencingOperations,
  schemaReferences,
  schemaSummaryMeta,
  schemaToTypeRef,
  schemaUsage,
} from "./apiContract.ts";
import { AsyncState, StatusBadge } from "../patterns/index.ts";
import { Button, ConsoleIcon, Input, toast } from "@docfabric/ui";
import {
  MarkdownText,
  NonObjectSummaryBlock,
  SchemaFieldTree,
} from "./SchemaStructureView.tsx";
import { MethodBadge } from "./ApiContractOperationsTab.tsx";

const CATEGORY_LABELS: { key: SchemaCategory; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "entity", label: "核心实体" },
  { key: "request", label: "请求" },
  { key: "response", label: "响应" },
];

/** P6-T004 & ADR-075 数据模型阅读：独立分栏滚动、非对象/枚举/数组/联合完整呈现、并排对照、引用关系与导航回退。 */
export function ApiContractSchemasTab({
  contract,
  selectedSchemaName,
  onSelectSchemaName,
  onOpenOperationTab,
}: {
  contract: ApiDefinitionContract;
  selectedSchemaName?: string | null;
  onSelectSchemaName?: (name: string | null) => void;
  onOpenOperationTab?: (opKey: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SchemaCategory>("all");
  const [internalSelectedName, setInternalSelectedName] = useState<
    string | null
  >(null);
  const [historyStack, setHistoryStack] = useState<string[]>([]);

  const selectedName =
    selectedSchemaName !== undefined
      ? selectedSchemaName
      : internalSelectedName;
  const setSelectedName = (next: string | null) => {
    setInternalSelectedName(next);
    onSelectSchemaName?.(next);
  };

  const detailScrollRef = useRef<HTMLDivElement>(null);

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
  const activeName = active?.name ?? null;

  useEffect(() => {
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
  }, [activeName, contract]);

  const selectRef = (ref: string) => {
    if (activeName && activeName !== ref) {
      setHistoryStack((prev) => [...prev, activeName]);
    }
    setCategory("all");
    setQuery("");
    setSelectedName(ref);
  };

  const handleBack = () => {
    const prev = historyStack[historyStack.length - 1];
    if (!prev) return;
    setHistoryStack((stack) => stack.slice(0, -1));
    setCategory("all");
    setQuery("");
    setSelectedName(prev);
  };

  const handleSidebarSelect = (name: string) => {
    setHistoryStack([]);
    setSelectedName(name);
    if (
      typeof window !== "undefined" &&
      window.innerWidth < 1280 &&
      detailScrollRef.current
    ) {
      detailScrollRef.current.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface xl:h-[calc(100vh-14rem)] xl:min-h-[560px] xl:max-h-[920px] xl:flex-row">
      <aside
        aria-label="数据模型列表与筛选"
        className="flex shrink-0 flex-col border-b border-border bg-muted/30 xl:min-h-0 xl:w-72 xl:border-b-0 xl:border-r"
      >
        <div className="shrink-0 space-y-2.5 border-b border-border p-3.5">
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
            placeholder="模型名、枚举、描述或属性"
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
        <div
          data-testid="api-schemas-list-scroll"
          className="max-h-[320px] overflow-y-auto p-2 xl:min-h-0 xl:max-h-none xl:flex-1"
        >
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
                      onClick={() => handleSidebarSelect(schema.name)}
                      aria-current={isActive ? "true" : undefined}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        isActive
                          ? "border-primary/30 bg-accent"
                          : "border-transparent hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`truncate font-mono text-xs font-medium ${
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
                        {schemaSummaryMeta(schema)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
      <div
        ref={detailScrollRef}
        data-testid="api-schema-detail"
        className="@container min-w-0 flex-1 p-5 xl:min-h-0 xl:overflow-y-auto"
      >
        {active ? (
          <SchemaDetail
            contract={contract}
            schema={active}
            canGoBack={historyStack.length > 0}
            onGoBack={handleBack}
            onSelectRef={selectRef}
            onOpenOperationTab={onOpenOperationTab}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            选择左侧数据模型查看结构、约束与引用关系。
          </p>
        )}
      </div>
    </div>
  );
}

function SchemaDetail({
  contract,
  schema,
  canGoBack,
  onGoBack,
  onSelectRef,
  onOpenOperationTab,
}: {
  contract: ApiDefinitionContract;
  schema: ApiContractSchema;
  canGoBack: boolean;
  onGoBack: () => void;
  onSelectRef: (name: string) => void;
  onOpenOperationTab?: (opKey: string) => void;
}) {
  const [view, setView] = useState<"split" | "structure" | "example">("split");
  const references = useMemo(
    () => schemaReferences(contract, schema.name),
    [contract, schema.name],
  );
  const operations = useMemo(
    () => referencingOperations(contract, schema.name),
    [contract, schema.name],
  );
  const fields = useMemo(
    () => buildSchemaFieldTree(contract, schema.name),
    [contract, schema.name],
  );
  const itemFields = useMemo(
    () =>
      fields.length === 0 && schema.items
        ? buildTypeRefFieldTree(contract, schema.items)
        : [],
    [contract, fields.length, schema.items],
  );
  const additionalFields = useMemo(
    () =>
      fields.length === 0 && !schema.items && schema.additionalProperties
        ? buildTypeRefFieldTree(contract, schema.additionalProperties)
        : [],
    [contract, fields.length, schema.items, schema.additionalProperties],
  );

  const typeRef = useMemo(() => schemaToTypeRef(schema), [schema]);
  const sampleCandidates = useMemo(
    () => buildSampleCandidates(contract, typeRef),
    [contract, typeRef],
  );
  const activeSample = sampleCandidates[0] ?? null;
  const sampleJson = activeSample?.jsonText ?? null;

  const effectiveView = !sampleJson ? "structure" : view;

  return (
    <article className="space-y-5">
      <header className="space-y-2 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canGoBack && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onGoBack}
                className="gap-1"
              >
                <ConsoleIcon name="arrow_back" size={12} />
                返回上一模型
              </Button>
            )}
            <h2 className="font-mono text-base font-semibold text-foreground">
              {schema.name}
            </h2>
            <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-secondary-foreground">
              {formatTypeSignature(schema)}
            </span>
            {schema.nullable && (
              <StatusBadge tone="accent" className="text-[10px]">
                nullable
              </StatusBadge>
            )}
            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
              JSON Schema 2020-12
            </span>
            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
              OpenAPI {contract.openapiVersion}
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
          {sampleJson && (
            <div className="flex flex-wrap items-center gap-1">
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
                variant={effectiveView === "structure" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setView("structure")}
                className="h-6 px-2 text-[11px]"
              >
                结构定义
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
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(sampleJson)
                    .then(() => toast.success("已复制模型 JSON 示例"))
                    .catch(() => toast.error("复制失败"));
                }}
                className="h-6 gap-1 px-2 text-[11px]"
              >
                <ConsoleIcon name="copy" size={12} />
                复制
              </Button>
            </div>
          )}
        </div>
        {schema.description && <MarkdownText text={schema.description} />}
        {schema.cycle && (
          <p className="rounded-lg border border-primary/30 bg-accent px-3 py-2 text-[11px] text-primary">
            该模型存在循环引用：引用闭环在属性树中折叠显示，不会无限展开。
          </p>
        )}
      </header>

      <div
        className={
          effectiveView === "split"
            ? "grid grid-cols-1 gap-4 @[660px]:grid-cols-[minmax(0,1.4fr)_minmax(260px,1fr)] @[660px]:items-start"
            : "space-y-4"
        }
      >
        {effectiveView !== "example" && (
          <section
            aria-labelledby="schema-properties"
            className="min-w-0 space-y-3"
          >
            <h3
              id="schema-properties"
              className="text-xs font-semibold text-muted-foreground"
            >
              {fields.length > 0
                ? `属性结构（${fields.length}）`
                : "模型定义与约束"}
            </h3>

            <NonObjectSummaryBlock
              contract={contract}
              schema={schema}
              hasFields={
                fields.length > 0 ||
                itemFields.length > 0 ||
                additionalFields.length > 0
              }
              onInspectSchema={onSelectRef}
            />

            {fields.length > 0 && (
              <SchemaFieldTree
                contract={contract}
                schemaName={schema.name}
                fields={fields}
                onInspectSchema={onSelectRef}
              />
            )}

            {itemFields.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">
                  数组元素字段结构
                </p>
                <SchemaFieldTree
                  contract={contract}
                  schemaName={schema.items?.ref ?? undefined}
                  fields={itemFields}
                  onInspectSchema={onSelectRef}
                />
              </div>
            )}

            {additionalFields.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">
                  字典值字段结构
                </p>
                <SchemaFieldTree
                  contract={contract}
                  schemaName={schema.additionalProperties?.ref ?? undefined}
                  fields={additionalFields}
                  onInspectSchema={onSelectRef}
                />
              </div>
            )}

            {schema.allOf.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-2.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  继承组合（allOf）
                </span>
                <CompositionRow
                  label="allOf"
                  refs={schema.allOf}
                  onSelectRef={onSelectRef}
                />
              </div>
            )}
          </section>
        )}

        {effectiveView !== "structure" && sampleJson && activeSample && (
          <section aria-label="模型 JSON 示例" className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-muted-foreground">
                JSON 示例
              </h3>
              <StatusBadge
                tone={activeSample.isNative ? "accent" : "neutral"}
                className="text-[10px]"
              >
                {activeSample.isNative ? "原生示例" : "Schema 生成示例"}
              </StatusBadge>
            </div>
            <pre
              tabIndex={0}
              data-testid="schema-detail-sample-json"
              className="max-h-96 overflow-auto rounded-xl border border-border bg-muted/20 p-3 font-mono text-[11px] leading-relaxed text-foreground"
            >
              <code>{sampleJson}</code>
            </pre>
          </section>
        )}
      </div>

      <section className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-border p-3">
          <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
            引用此模型的接口（{operations.length}）
          </h3>
          {operations.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              没有接口引用该模型。
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {operations.map((operation) => {
                const key = operationKey(operation);
                const rowContent = (
                  <>
                    <span className="mt-0.5 shrink-0">
                      <MethodBadge method={operation.method} />
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5 text-left">
                      <span className="block break-all font-mono text-[11px] font-medium text-primary decoration-dotted underline-offset-2 group-hover:underline">
                        {operation.path}
                      </span>
                      {operation.summary && (
                        <span
                          className="block truncate text-[11px] text-muted-foreground"
                          title={operation.summary}
                        >
                          {operation.summary}
                        </span>
                      )}
                    </span>
                    {onOpenOperationTab && (
                      <ConsoleIcon
                        name="chevron_right"
                        size={14}
                        className="mt-0.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                      />
                    )}
                  </>
                );
                return (
                  <li key={key} className="py-1.5 first:pt-0 last:pb-0">
                    {onOpenOperationTab ? (
                      <button
                        type="button"
                        onClick={() => onOpenOperationTab(key)}
                        className="group -mx-1.5 flex w-[calc(100%+0.75rem)] items-start gap-2 rounded-md px-1.5 py-1 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {rowContent}
                      </button>
                    ) : (
                      <div className="flex items-start gap-2 px-1 py-0.5">
                        {rowContent}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="rounded-xl border border-border p-3">
          <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
            跨模型引用
          </h3>
          <div className="space-y-1.5 text-[11px] text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <span>Inbound：</span>
              {references.inbound.length === 0
                ? "无"
                : references.inbound.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => onSelectRef(name)}
                      className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-primary hover:bg-accent"
                    >
                      {name}
                    </button>
                  ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>Outbound：</span>
              {references.outbound.length === 0
                ? "无"
                : references.outbound.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => onSelectRef(name)}
                      className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-primary hover:bg-accent"
                    >
                      {name}
                    </button>
                  ))}
            </div>
          </div>
        </div>
      </section>
    </article>
  );
}

function CompositionRow({
  label,
  refs,
  onSelectRef,
}: {
  label: string;
  refs: string[];
  onSelectRef: (name: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
      <span className="font-mono">{label}：</span>
      {refs.map((ref) => (
        <button
          key={ref}
          type="button"
          onClick={() => onSelectRef(ref)}
          className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-primary hover:bg-accent"
        >
          {ref}
        </button>
      ))}
    </div>
  );
}
