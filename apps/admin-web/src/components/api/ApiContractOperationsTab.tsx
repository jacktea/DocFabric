import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import type {
  ApiContractOperation,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  constraintLabels,
  effectiveSecurity,
  filterOperations,
  operationGroups,
  operationKey,
  requirementLabel,
  schemaByName,
  securityLabel,
  typeLabel,
} from "./apiContract.ts";
import { AsyncState, StatusBadge, type StatusTone } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  Button,
  ConsoleIcon,
  Input,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import { SchemaStructureView } from "./SchemaStructureView.tsx";
import { ApiTryItPanel } from "./ApiTryItPanel.tsx";

const METHOD_TONES: Record<string, StatusTone> = {
  GET: "accent",
  POST: "accent",
  PUT: "warning",
  PATCH: "accent",
  DELETE: "danger",
};

export function MethodBadge({ method }: { method: string }) {
  return (
    <StatusBadge
      tone={METHOD_TONES[method] ?? "neutral"}
      className="rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide"
    >
      {method}
    </StatusBadge>
  );
}

/** P6-T004 & ADR-075 接口阅读：独立分栏滚动、请求/响应内联 Schema 展开、JSON 示例、模型速览与受控 Try-It 调试。 */
export function ApiContractOperationsTab({
  contract,
  apiDefinitionId,
  revision,
  service,
  selectedOperationKey,
  onSelectOperationKey,
  onOpenSchemaTab,
}: {
  contract: ApiDefinitionContract;
  apiDefinitionId?: string;
  revision?: number;
  service?: ApiDefinitionService;
  selectedOperationKey?: string | null;
  onSelectOperationKey?: (key: string | null) => void;
  onOpenSchemaTab?: (schemaName: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    null,
  );
  const [inspectorHistory, setInspectorHistory] = useState<string[]>([]);

  const selectedId =
    selectedOperationKey !== undefined
      ? selectedOperationKey
      : internalSelectedId;
  const setSelectedId = (next: string | null) => {
    setInternalSelectedId(next);
    onSelectOperationKey?.(next);
  };

  const detailScrollRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(
    () => filterOperations(contract, query, tag),
    [contract, query, tag],
  );
  const groups = useMemo(() => operationGroups(visible), [visible]);
  const active =
    visible.find((operation) => operationKey(operation) === selectedId) ??
    visible[0] ??
    null;
  const activeKey = active ? operationKey(active) : null;

  useEffect(() => {
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
  }, [activeKey, contract]);

  const handleSelectOperation = (key: string) => {
    setSelectedId(key);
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

  const openSchemaInspector = (name: string) => {
    if (!schemaByName(contract, name)) return;
    setInspectorHistory((prev) =>
      prev[prev.length - 1] === name ? prev : [...prev, name],
    );
  };

  const inspectedSchemaName =
    inspectorHistory[inspectorHistory.length - 1] ?? null;
  const inspectedSchema = inspectedSchemaName
    ? schemaByName(contract, inspectedSchemaName)
    : null;

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface xl:h-[calc(100vh-14rem)] xl:min-h-[560px] xl:max-h-[920px] xl:flex-row">
        <aside
          aria-label="接口列表与筛选"
          className="flex shrink-0 flex-col border-b border-border bg-muted/30 xl:min-h-0 xl:w-72 xl:border-b-0 xl:border-r"
        >
          <div className="shrink-0 space-y-2.5 border-b border-border p-3.5">
            <div className="space-y-1">
              <label
                className="block text-xs font-medium text-muted-foreground"
                htmlFor="contract-operation-search"
              >
                搜索接口
              </label>
              <Input
                id="contract-operation-search"
                size="sm"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedId(null);
                }}
                placeholder="路径、方法、operationId 或摘要"
              />
            </div>
            <div className="space-y-1">
              <span className="block text-xs font-medium text-muted-foreground">
                按 Tag 过滤
              </span>
              <SelectControl
                aria-label="按 Tag 过滤"
                size="sm"
                value={tag}
                onChange={(val) => {
                  setTag(val);
                  setSelectedId(null);
                }}
                options={[
                  {
                    value: "",
                    label: `全部接口（${contract.operations.length}）`,
                  },
                  ...contract.tags.map((entry) => ({
                    value: entry.name,
                    label: `${entry.name}（${entry.operationCount}）`,
                  })),
                ]}
              />
            </div>
          </div>
          {visible.length === 0 ? (
            <div className="p-6">
              <AsyncState
                state="no-results"
                title="没有匹配的接口"
                description="请调整搜索关键字或 Tag 过滤条件。"
                primaryAction={{
                  label: "清除筛选条件",
                  onClick: () => {
                    setQuery("");
                    setTag("");
                    setSelectedId(null);
                  },
                }}
              />
            </div>
          ) : (
            <div
              data-testid="api-operations-list-scroll"
              className="max-h-[360px] divide-y divide-border overflow-y-auto bg-surface xl:min-h-0 xl:max-h-none xl:flex-1"
            >
              {groups.map((group) => (
                <section key={group.tag} className="py-3">
                  <h2 className="px-4 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {group.tag}（{group.operations.length}）
                  </h2>
                  <ul className="mt-1">
                    {group.operations.map((operation) => {
                      const key = operationKey(operation);
                      const isActive = activeKey === key;
                      return (
                        <li key={key}>
                          <button
                            type="button"
                            onClick={() => handleSelectOperation(key)}
                            aria-current={isActive ? "true" : undefined}
                            className={`flex w-full items-start gap-2 px-4 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              isActive ? "bg-accent" : "hover:bg-muted/60"
                            }`}
                          >
                            <MethodBadge method={operation.method} />
                            <span className="min-w-0">
                              <span
                                className={`block truncate text-xs font-medium ${
                                  isActive
                                    ? "text-accent-foreground"
                                    : "text-secondary-foreground"
                                }`}
                              >
                                {operation.path}
                              </span>
                              <span
                                className={`block truncate text-[11px] ${
                                  isActive
                                    ? "text-secondary-foreground"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {operation.summary ??
                                  operation.operationId ??
                                  "未命名操作"}
                              </span>
                            </span>
                            {operation.deprecated && (
                              <StatusBadge
                                tone="warning"
                                className="ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                              >
                                已弃用
                              </StatusBadge>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </aside>
        <div
          ref={detailScrollRef}
          data-testid="api-operation-detail"
          className="min-w-0 flex-1 p-5 xl:min-h-0 xl:overflow-y-auto"
        >
          {active ? (
            <OperationDetail
              contract={contract}
              operation={active}
              apiDefinitionId={apiDefinitionId}
              revision={revision ?? contract.revision}
              service={service}
              onInspectSchema={openSchemaInspector}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              选择左侧接口查看请求参数与响应。
            </p>
          )}
        </div>
      </div>

      {/* 原地数据模型快速预览抽屉：不丢失当前查看的接口位置 */}
      <Sheet
        open={Boolean(inspectedSchema)}
        onOpenChange={(open) => {
          if (!open) setInspectorHistory([]);
        }}
      >
        <SheetContent
          side="right"
          className="w-full overflow-y-auto sm:max-w-xl"
        >
          {inspectedSchema && (
            <div className="space-y-4">
              <SheetHeader>
                <div className="flex flex-wrap items-center gap-2 pr-6">
                  {inspectorHistory.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        setInspectorHistory((prev) => prev.slice(0, -1))
                      }
                      className="gap-1"
                    >
                      <ConsoleIcon name="arrow_back" size={12} />
                      返回
                    </Button>
                  )}
                  <SheetTitle className="font-mono text-base">
                    {inspectedSchema.name}
                  </SheetTitle>
                  <StatusBadge tone="neutral" className="text-[10px]">
                    {inspectedSchema.type}
                  </StatusBadge>
                </div>
                <SheetDescription>
                  {inspectedSchema.description ??
                    `共 ${inspectedSchema.properties.length} 个属性，支持逐层展开嵌套模型引用。`}
                </SheetDescription>
              </SheetHeader>

              <SchemaStructureView
                contract={contract}
                typeRef={{
                  type: inspectedSchema.type,
                  format: inspectedSchema.format,
                  nullable: inspectedSchema.nullable,
                  ref: inspectedSchema.name,
                  items: null,
                }}
                onInspectSchema={openSchemaInspector}
              />

              {onOpenSchemaTab && (
                <div className="flex justify-end border-t border-border pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const target = inspectedSchema.name;
                      setInspectorHistory([]);
                      onOpenSchemaTab(target);
                    }}
                    className="gap-1.5"
                  >
                    <ConsoleIcon name="open_in_new" size={14} />
                    前往「数据模型」页签完整查看
                  </Button>
                </div>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

function OperationDetail({
  contract,
  operation,
  apiDefinitionId,
  revision,
  service,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  operation: ApiContractOperation;
  apiDefinitionId?: string;
  revision: number;
  service?: ApiDefinitionService;
  onInspectSchema: (schemaName: string) => void;
}) {
  const effective = effectiveSecurity(operation, contract.security);
  const [tryItOpen, setTryItOpen] = useState(false);

  // Default expand 2xx responses (or the first response if none is 2xx).
  const initialExpandedStatuses = useMemo(() => {
    const next = new Set<string>();
    for (const r of operation.responses) {
      if (/^2\d\d$/.test(r.status)) next.add(r.status);
    }
    if (next.size === 0 && operation.responses[0]) {
      next.add(operation.responses[0].status);
    }
    return next;
  }, [operation]);

  const [expandedResponses, setExpandedResponses] = useState<Set<string>>(
    initialExpandedStatuses,
  );
  useEffect(() => {
    setExpandedResponses(initialExpandedStatuses);
  }, [initialExpandedStatuses]);

  const toggleResponse = (status: string) => {
    setExpandedResponses((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  };

  const allExpanded =
    operation.responses.length > 0 &&
    operation.responses.every((r) => expandedResponses.has(r.status));

  return (
    <article className="space-y-5">
      <header className="space-y-2 border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <MethodBadge method={operation.method} />
            <span className="text-sm font-semibold break-all text-foreground">
              {operation.path}
            </span>
            {operation.deprecated && (
              <StatusBadge
                tone="warning"
                className="rounded-full px-2 py-0.5 text-[11px]"
              >
                已弃用
              </StatusBadge>
            )}
          </div>
          {service && apiDefinitionId && (
            <Button
              type="button"
              variant={tryItOpen ? "secondary" : "default"}
              size="sm"
              data-testid="api-try-it-toggle"
              onClick={() => setTryItOpen((prev) => !prev)}
              className="shrink-0 gap-1.5"
            >
              <ConsoleIcon name="terminal" size={14} />
              {tryItOpen ? "收起调试" : "在线调试 (Try It)"}
            </Button>
          )}
        </div>
        <p className="text-sm text-secondary-foreground">
          {operation.summary ?? "—"}
        </p>
        {operation.description && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {operation.description}
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          operationId：{operation.operationId ?? "（未声明）"} · 安全：
          {securityLabel(operation, contract.security)}
        </p>
      </header>

      {tryItOpen && service && apiDefinitionId && (
        <ApiTryItPanel
          apiDefinitionId={apiDefinitionId}
          revision={revision}
          contract={contract}
          operation={operation}
          service={service}
          onClose={() => setTryItOpen(false)}
        />
      )}

      <section aria-labelledby="operation-parameters">
        <h3
          id="operation-parameters"
          className="mb-2 text-xs font-semibold text-muted-foreground"
        >
          请求参数（{operation.parameters.length}）
        </h3>
        {operation.parameters.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            该操作未声明参数。
          </p>
        ) : (
          <div
            tabIndex={0}
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          >
            <table className="min-w-full text-xs">
              <thead className="bg-muted/60 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">名称</th>
                  <th className="px-3 py-2 text-left font-medium">位置</th>
                  <th className="px-3 py-2 text-left font-medium">类型</th>
                  <th className="px-3 py-2 text-left font-medium">必填</th>
                  <th className="px-3 py-2 text-left font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {operation.parameters.map((parameter) => (
                  <tr key={`${parameter.in}-${parameter.name}`}>
                    <td className="px-3 py-2 font-medium text-secondary-foreground">
                      {parameter.name}
                      {parameter.deprecated && (
                        <StatusBadge
                          tone="warning"
                          className="ml-1.5 text-[10px]"
                        >
                          已弃用
                        </StatusBadge>
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {parameter.in}
                    </td>
                    <td className="px-3 py-2">
                      {parameter.schema.ref ? (
                        <button
                          type="button"
                          onClick={() =>
                            onInspectSchema(parameter.schema.ref as string)
                          }
                          className="font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {typeLabel(parameter.schema)}
                        </button>
                      ) : (
                        <TypePill
                          type={typeLabel(parameter.schema)}
                          nullable={parameter.schema.nullable}
                        />
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {parameter.required ? "是" : "否"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {parameter.description ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="operation-request-body" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="operation-request-body"
            className="text-xs font-semibold text-muted-foreground"
          >
            请求体
          </h3>
          {operation.requestBody && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <StatusBadge
                tone={operation.requestBody.required ? "warning" : "neutral"}
                className="text-[10px]"
              >
                {operation.requestBody.required ? "必填" : "可选"}
              </StatusBadge>
              <span>
                {operation.requestBody.contentTypes.join(", ") ||
                  "未声明 Content-Type"}
              </span>
            </div>
          )}
        </div>
        {!operation.requestBody ? (
          <p className="text-[11px] text-muted-foreground">该操作无请求体。</p>
        ) : (
          <div className="space-y-2">
            {operation.requestBody.description && (
              <p className="text-[11px] text-muted-foreground">
                {operation.requestBody.description}
              </p>
            )}
            <SchemaStructureView
              contract={contract}
              typeRef={operation.requestBody.schema}
              onInspectSchema={onInspectSchema}
            />
          </div>
        )}
      </section>

      <section aria-labelledby="operation-responses" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="operation-responses"
            className="text-xs font-semibold text-muted-foreground"
          >
            响应（{operation.responses.length}）
          </h3>
          {operation.responses.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                if (allExpanded) {
                  setExpandedResponses(new Set());
                } else {
                  setExpandedResponses(
                    new Set(operation.responses.map((r) => r.status)),
                  );
                }
              }}
              className="h-6 px-2 text-[11px]"
            >
              {allExpanded ? "全部收起" : "全部展开"}
            </Button>
          )}
        </div>
        {operation.responses.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            该操作未声明响应。
          </p>
        ) : (
          <div className="space-y-2">
            {operation.responses.map((response) => {
              const isOpen = expandedResponses.has(response.status);
              const isSuccess = /^2\d\d$/.test(response.status);
              const statusTone: StatusTone = isSuccess
                ? "accent"
                : /^[45]\d\d$/.test(response.status)
                  ? "warning"
                  : "neutral";
              return (
                <div
                  key={response.status}
                  className="overflow-hidden rounded-xl border border-border bg-background"
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleResponse(response.status)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <ConsoleIcon
                        name={isOpen ? "expand_more" : "chevron_right"}
                        size={15}
                        className="text-muted-foreground"
                      />
                      <StatusBadge
                        tone={statusTone}
                        className="font-mono text-[11px]"
                      >
                        {response.status}
                      </StatusBadge>
                      <span className="truncate text-xs text-secondary-foreground">
                        {response.description ?? "—"}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                      <span>{response.contentTypes.join(", ") || "—"}</span>
                      <span className="font-mono text-secondary-foreground">
                        {typeLabel(response.schema)}
                      </span>
                    </div>
                  </button>
                  {isOpen && (
                    <div className="space-y-2 border-t border-border bg-muted/10 p-3">
                      <SchemaStructureView
                        contract={contract}
                        typeRef={response.schema}
                        onInspectSchema={onInspectSchema}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="operation-security">
        <h3
          id="operation-security"
          className="mb-2 text-xs font-semibold text-muted-foreground"
        >
          安全要求
        </h3>
        <div className="rounded-xl border border-border p-3 text-xs text-muted-foreground">
          {effective.requirements.length === 0 ? (
            <p>
              {effective.source === "operation"
                ? "操作显式关闭鉴权（security: []）。"
                : "root 未声明鉴权。"}
            </p>
          ) : (
            <ul className="space-y-1">
              {effective.requirements.map((requirement, index) => (
                <li key={index} className="flex items-start gap-2">
                  <span>{index + 1}.</span>
                  <span>{requirementLabel(requirement)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">
            {effective.source === "operation"
              ? "来源：操作显式声明（覆盖 root）。"
              : "来源：操作未声明 security，继承 root。"}
          </p>
        </div>
      </section>
    </article>
  );
}

/** Shared 3.1 nullability pill: the normalized model never emits "null" as a type name. */
export function TypePill({
  type,
  nullable,
}: {
  type: string;
  nullable: boolean;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-mono text-[11px] text-secondary-foreground">
        {type}
      </span>
      {nullable && (
        <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
          null
        </span>
      )}
    </span>
  );
}

// Re-export constraintLabels reference so unused-import lint stays happy if referenced externally.
export { constraintLabels };
