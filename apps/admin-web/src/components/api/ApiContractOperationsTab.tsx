import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import type {
  ApiContractHeader,
  ApiContractOperation,
  ApiContractResponse,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  constraintLabels,
  effectiveSecurity,
  filterOperations,
  formatTypeSignature,
  operationGroups,
  operationKey,
  operationTag,
  parameterEnumValues,
  parameterExampleText,
  preferredMediaIndex,
  requirementLabel,
  resolveMediaTypes,
  schemaByName,
  schemaSummaryMeta,
  schemaToTypeRef,
  securityLabel,
  typeLabel,
} from "./apiContract.ts";
import { markdownPlainText } from "./safeMarkdown.ts";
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
import { MarkdownText, SchemaStructureView } from "./SchemaStructureView.tsx";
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

/** P6-T004 & ADR-075 接口阅读：Summary 优先导航、Tag 折叠、参数全量约束、多 Content-Type、响应 Headers 与受控 Try-It 调试。 */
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

  // 默认折叠状态：小规模契约全部展开；大型契约（>6 个分组且 >30 个接口）默认仅展开首个/当前分组。
  const [collapsedTags, setCollapsedTags] = useState<Set<string>>(() => {
    const allGroups = operationGroups(contract.operations);
    if (allGroups.length > 6 && contract.operations.length > 30) {
      return new Set(allGroups.slice(1).map((g) => g.tag));
    }
    return new Set();
  });

  useEffect(() => {
    const allGroups = operationGroups(contract.operations);
    if (allGroups.length > 6 && contract.operations.length > 30) {
      const keepTag = allGroups[0]?.tag;
      setCollapsedTags(
        new Set(allGroups.filter((g) => g.tag !== keepTag).map((g) => g.tag)),
      );
    } else {
      setCollapsedTags(new Set());
    }
  }, [contract]);

  // 外部跳入或切换选中接口时，确保其所属 Tag 分组处于展开状态。
  useEffect(() => {
    if (!active) return;
    const activeTag = operationTag(active);
    setCollapsedTags((prev) => {
      if (!prev.has(activeTag)) return prev;
      const next = new Set(prev);
      next.delete(activeTag);
      return next;
    });
  }, [activeKey, active]);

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

  const isFiltering = Boolean(query.trim() || tag);
  const allGroupsCollapsed =
    groups.length > 0 && groups.every((g) => collapsedTags.has(g.tag));

  const toggleGroup = (groupTag: string) => {
    setCollapsedTags((prev) => {
      const next = new Set(prev);
      if (next.has(groupTag)) next.delete(groupTag);
      else next.add(groupTag);
      return next;
    });
  };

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
                placeholder="摘要、路径、方法或 operationId"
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
            {groups.length > 1 && !isFiltering && (
              <div className="flex items-center justify-between pt-0.5 text-[11px] text-muted-foreground">
                <span>{groups.length} 个分组</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    if (allGroupsCollapsed) {
                      setCollapsedTags(new Set());
                    } else {
                      setCollapsedTags(new Set(groups.map((g) => g.tag)));
                    }
                  }}
                  className="h-5 px-1.5 text-[11px]"
                >
                  {allGroupsCollapsed ? "全部展开" : "全部收起"}
                </Button>
              </div>
            )}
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
              {groups.map((group) => {
                const isCollapsed =
                  !isFiltering && collapsedTags.has(group.tag);
                return (
                  <section key={group.tag} className="py-1.5">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleGroup(group.tag)}
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-1.5 text-left transition-colors hover:bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                        <ConsoleIcon
                          name={isCollapsed ? "chevron_right" : "expand_more"}
                          size={14}
                          className="shrink-0"
                        />
                        <span className="truncate">{group.tag}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {group.operations.length}
                      </span>
                    </button>
                    {!isCollapsed && (
                      <ul className="mt-0.5">
                        {group.operations.map((operation) => {
                          const key = operationKey(operation);
                          const isActive = activeKey === key;
                          const primaryTitle =
                            operation.summary ??
                            operation.operationId ??
                            operation.path;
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
                                <span className="min-w-0 flex-1">
                                  <span
                                    className={`block truncate text-xs font-medium ${
                                      isActive
                                        ? "text-accent-foreground"
                                        : "text-secondary-foreground"
                                    }`}
                                  >
                                    {primaryTitle}
                                  </span>
                                  <span
                                    className={`block truncate font-mono text-[11px] ${
                                      isActive
                                        ? "text-secondary-foreground"
                                        : "text-muted-foreground"
                                    }`}
                                  >
                                    {operation.path}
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
                    )}
                  </section>
                );
              })}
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
          className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl"
        >
          {inspectedSchema && (
            <>
              <SheetHeader className="border-b border-border px-5 pt-5 pb-3.5">
                <div className="flex flex-wrap items-center gap-2 pr-7">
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
                  <StatusBadge tone="neutral" className="font-mono text-[10px]">
                    {formatTypeSignature(inspectedSchema)}
                  </StatusBadge>
                </div>
                <SheetDescription>
                  {schemaSummaryMeta(inspectedSchema)} · 原地模型快速预览
                </SheetDescription>
              </SheetHeader>

              <div className="space-y-4 p-5">
                <SchemaStructureView
                  contract={contract}
                  typeRef={schemaToTypeRef(inspectedSchema)}
                  defaultView="tree"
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
            </>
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

  const reqMediaList = useMemo(
    () =>
      operation.requestBody ? resolveMediaTypes(operation.requestBody) : [],
    [operation.requestBody],
  );
  const [selectedReqMediaIdx, setSelectedReqMediaIdx] = useState(() =>
    preferredMediaIndex(reqMediaList),
  );
  useEffect(() => {
    setSelectedReqMediaIdx(preferredMediaIndex(reqMediaList));
  }, [reqMediaList]);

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

  const activeReqMedia =
    reqMediaList[selectedReqMediaIdx] ?? reqMediaList[0] ?? null;

  return (
    <article className="space-y-5">
      <header className="space-y-2.5 border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">
                {operation.summary ?? operation.operationId ?? operation.path}
              </h2>
              {operation.deprecated && (
                <StatusBadge
                  tone="warning"
                  className="rounded-full px-2 py-0.5 text-[11px]"
                >
                  已弃用
                </StatusBadge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <MethodBadge method={operation.method} />
              <code className="rounded border border-border bg-muted/40 px-2 py-0.5 font-mono text-xs break-all text-secondary-foreground">
                {operation.path}
              </code>
              {operation.tags.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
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
        {operation.description && <MarkdownText text={operation.description} />}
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
                  <th className="px-3 py-2 text-left font-medium">
                    说明与约束
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border align-top">
                {operation.parameters.map((parameter) => {
                  const enums = parameterEnumValues(contract, parameter);
                  const constraints = constraintLabels(
                    parameter.schema.constraints,
                  );
                  const exampleTxt = parameterExampleText(parameter);
                  const desc =
                    parameter.description ??
                    parameter.schema.description ??
                    null;
                  const itemRef = parameter.schema.items?.ref ?? null;

                  return (
                    <tr key={`${parameter.in}-${parameter.name}`}>
                      <td className="px-3 py-2 font-mono font-medium text-secondary-foreground">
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
                        <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]">
                          {parameter.in}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {parameter.schema.ref ? (
                          <span className="inline-flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                onInspectSchema(parameter.schema.ref as string)
                              }
                              className="font-mono text-[11px] text-primary underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {typeLabel(parameter.schema)}
                            </button>
                            {parameter.schema.nullable && (
                              <span className="rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                                null
                              </span>
                            )}
                          </span>
                        ) : itemRef ? (
                          <span className="inline-flex flex-wrap items-center gap-0.5 font-mono text-[11px] text-secondary-foreground">
                            <span>array&lt;</span>
                            <button
                              type="button"
                              onClick={() => onInspectSchema(itemRef)}
                              className="text-primary underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {itemRef}
                            </button>
                            <span>&gt;</span>
                            {parameter.schema.nullable && (
                              <span className="ml-1 rounded border border-primary/30 bg-accent px-1 text-[10px] text-primary">
                                null
                              </span>
                            )}
                          </span>
                        ) : (
                          <TypePill
                            type={formatTypeSignature(parameter.schema)}
                            nullable={parameter.schema.nullable}
                          />
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {parameter.required ? (
                          <span className="font-medium text-destructive">
                            必填
                          </span>
                        ) : (
                          "可选"
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        <div className="space-y-1">
                          {desc ? (
                            <MarkdownText text={desc} compact />
                          ) : (
                            enums.length === 0 &&
                            constraints.length === 0 &&
                            !exampleTxt && <span>—</span>
                          )}
                          {(enums.length > 0 ||
                            constraints.length > 0 ||
                            exampleTxt) && (
                            <div className="flex flex-wrap items-center gap-1">
                              {enums.map((v) => (
                                <code
                                  key={v}
                                  className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground"
                                >
                                  {v}
                                </code>
                              ))}
                              {constraints.map((label) => (
                                <span
                                  key={label}
                                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]"
                                >
                                  {label}
                                </span>
                              ))}
                              {exampleTxt && (
                                <span className="rounded border border-primary/25 bg-accent/40 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
                                  示例: {exampleTxt}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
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
              {reqMediaList.length <= 1 ? (
                <span className="font-mono">
                  {reqMediaList[0]?.contentType ??
                    (operation.requestBody.contentTypes.join(", ") ||
                      "未声明 Content-Type")}
                </span>
              ) : (
                <div
                  role="tablist"
                  aria-label="请求体 Content-Type 切换"
                  className="flex flex-wrap items-center gap-1"
                >
                  {reqMediaList.map((media, idx) => (
                    <Button
                      key={media.contentType}
                      type="button"
                      role="tab"
                      aria-selected={selectedReqMediaIdx === idx}
                      variant={
                        selectedReqMediaIdx === idx ? "secondary" : "outline"
                      }
                      size="xs"
                      onClick={() => setSelectedReqMediaIdx(idx)}
                      className="h-6 px-2 font-mono text-[10px]"
                    >
                      {media.contentType}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        {!operation.requestBody ? (
          <p className="text-[11px] text-muted-foreground">该操作无请求体。</p>
        ) : (
          <div className="space-y-2">
            {operation.requestBody.description && (
              <MarkdownText text={operation.requestBody.description} compact />
            )}
            <SchemaStructureView
              contract={contract}
              typeRef={activeReqMedia?.schema ?? operation.requestBody.schema}
              mediaExample={activeReqMedia?.example}
              mediaExamples={activeReqMedia?.examples}
              fallbackExample={operation.requestBody.example}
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
            {operation.responses.map((response) => (
              <ResponseAccordionItem
                key={response.status}
                contract={contract}
                response={response}
                isOpen={expandedResponses.has(response.status)}
                onToggle={() => toggleResponse(response.status)}
                onInspectSchema={onInspectSchema}
              />
            ))}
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

function ResponseAccordionItem({
  contract,
  response,
  isOpen,
  onToggle,
  onInspectSchema,
}: {
  contract: ApiDefinitionContract;
  response: ApiContractResponse;
  isOpen: boolean;
  onToggle: () => void;
  onInspectSchema: (schemaName: string) => void;
}) {
  const mediaList = useMemo(() => resolveMediaTypes(response), [response]);
  const [selectedMediaIdx, setSelectedMediaIdx] = useState(() =>
    preferredMediaIndex(mediaList),
  );
  useEffect(() => {
    setSelectedMediaIdx(preferredMediaIndex(mediaList));
  }, [mediaList]);

  const activeMedia = mediaList[selectedMediaIdx] ?? mediaList[0] ?? null;
  const headers = response.headers ?? [];

  const isSuccess = /^2\d\d$/.test(response.status);
  const statusTone: StatusTone = isSuccess
    ? "accent"
    : /^[45]\d\d$/.test(response.status)
      ? "warning"
      : "neutral";

  const previewSummary = response.description
    ? markdownPlainText(response.description) || response.description
    : "—";

  const hasBodySchema = Boolean(
    activeMedia ||
    response.schema.type !== "unknown" ||
    response.schema.ref ||
    response.example !== undefined,
  );

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ConsoleIcon
            name={isOpen ? "expand_more" : "chevron_right"}
            size={15}
            className="text-muted-foreground"
          />
          <StatusBadge tone={statusTone} className="font-mono text-[11px]">
            {response.status}
          </StatusBadge>
          <span className="truncate text-xs text-secondary-foreground">
            {previewSummary}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
          {headers.length > 0 && (
            <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]">
              Headers ({headers.length})
            </span>
          )}
          <span className="font-mono">
            {response.contentTypes.join(", ") || "—"}
          </span>
          <span className="font-mono text-secondary-foreground">
            {typeLabel(activeMedia?.schema ?? response.schema)}
          </span>
        </div>
      </button>
      {isOpen && (
        <div className="space-y-3 border-t border-border bg-muted/10 p-3">
          {response.description && (
            <MarkdownText text={response.description} compact />
          )}

          {headers.length > 0 && (
            <ResponseHeadersBlock
              headers={headers}
              onInspectSchema={onInspectSchema}
            />
          )}

          {mediaList.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-muted-foreground">Content-Type：</span>
              {mediaList.map((media, idx) => (
                <Button
                  key={media.contentType}
                  type="button"
                  variant={selectedMediaIdx === idx ? "secondary" : "outline"}
                  size="xs"
                  onClick={() => setSelectedMediaIdx(idx)}
                  className="h-6 px-2 font-mono text-[10px]"
                >
                  {media.contentType}
                </Button>
              ))}
            </div>
          )}

          {hasBodySchema ? (
            <SchemaStructureView
              contract={contract}
              typeRef={activeMedia?.schema ?? response.schema}
              mediaExample={activeMedia?.example}
              mediaExamples={activeMedia?.examples}
              fallbackExample={response.example}
              onInspectSchema={onInspectSchema}
            />
          ) : (
            <p className="text-[11px] text-muted-foreground">
              无响应体（Empty Body）。
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ResponseHeadersBlock({
  headers,
  onInspectSchema,
}: {
  headers: ApiContractHeader[];
  onInspectSchema: (schemaName: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-[11px] font-semibold text-muted-foreground">
        响应头（Headers · {headers.length}）
      </h4>
      <div
        tabIndex={0}
        className="overflow-x-auto rounded-lg border border-border bg-background focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
      >
        <table className="min-w-full text-[11px]">
          <thead className="bg-muted/50 text-muted-foreground">
            <tr>
              <th className="px-2.5 py-1.5 text-left font-medium">名称</th>
              <th className="px-2.5 py-1.5 text-left font-medium">类型</th>
              <th className="px-2.5 py-1.5 text-left font-medium">
                说明与约束
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border align-top">
            {headers.map((hdr) => {
              const constraints = constraintLabels(hdr.schema.constraints);
              const enums = hdr.schema.enum ?? [];
              const exVal =
                hdr.example !== undefined
                  ? hdr.example
                  : hdr.schema.example !== undefined
                    ? hdr.schema.example
                    : undefined;
              return (
                <tr key={hdr.name}>
                  <td className="px-2.5 py-1.5 font-mono font-medium text-secondary-foreground">
                    {hdr.name}
                    {hdr.required && (
                      <span className="ml-0.5 text-destructive" title="必填">
                        *
                      </span>
                    )}
                    {hdr.deprecated && (
                      <StatusBadge tone="warning" className="ml-1 text-[10px]">
                        已弃用
                      </StatusBadge>
                    )}
                  </td>
                  <td className="px-2.5 py-1.5">
                    {hdr.schema.ref ? (
                      <button
                        type="button"
                        onClick={() => onInspectSchema(hdr.schema.ref!)}
                        className="font-mono text-primary underline decoration-dotted underline-offset-2"
                      >
                        {hdr.schema.ref}
                      </button>
                    ) : (
                      <TypePill
                        type={formatTypeSignature(hdr.schema)}
                        nullable={hdr.schema.nullable}
                      />
                    )}
                  </td>
                  <td className="px-2.5 py-1.5 text-muted-foreground">
                    <div className="space-y-1">
                      {hdr.description ? (
                        <MarkdownText text={hdr.description} compact />
                      ) : (
                        enums.length === 0 &&
                        constraints.length === 0 &&
                        exVal === undefined && <span>—</span>
                      )}
                      {(enums.length > 0 ||
                        constraints.length > 0 ||
                        exVal !== undefined) && (
                        <div className="flex flex-wrap gap-1">
                          {enums.map((v) => (
                            <code
                              key={v}
                              className="rounded border border-border bg-muted/40 px-1 py-0.5 font-mono text-[10px]"
                            >
                              {v}
                            </code>
                          ))}
                          {constraints.map((c) => (
                            <span
                              key={c}
                              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px]"
                            >
                              {c}
                            </span>
                          ))}
                          {exVal !== undefined && (
                            <span className="rounded border border-primary/25 bg-accent/40 px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
                              示例:{" "}
                              {typeof exVal === "string"
                                ? exVal
                                : JSON.stringify(exVal)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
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
