import { useMemo, useState } from "react";
import type {
  ApiContractOperation,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import { ViewNoResults } from "../common/ListStates.tsx";
import {
  effectiveSecurity,
  filterOperations,
  operationGroups,
  requirementLabel,
  securityLabel,
  typeLabel,
} from "./apiContract.ts";

const METHOD_STYLES: Record<string, string> = {
  GET: "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  POST: "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  PUT: "bg-amber-50 text-amber-700 border-amber-200",
  PATCH:
    "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  DELETE: "bg-rose-50 text-rose-700 border-rose-200",
};

export function MethodBadge({ method }: { method: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${
        METHOD_STYLES[method] ??
        "bg-[var(--console-sidebar)] text-[var(--console-muted)] border-[var(--console-line)]"
      }`}
    >
      {method}
    </span>
  );
}

/** P6-T004 接口阅读：Tag 过滤、搜索、分组、废弃标记与请求/响应细节。 */
export function ApiContractOperationsTab({
  contract,
}: {
  contract: ApiDefinitionContract;
}) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const visible = useMemo(
    () => filterOperations(contract, query, tag),
    [contract, query, tag],
  );
  const groups = useMemo(() => operationGroups(visible), [visible]);
  const active =
    visible.find((operation) => operationKey(operation) === selectedId) ??
    visible[0] ??
    null;

  return (
    <div className="console-panel flex-1 min-w-0 flex flex-col overflow-hidden xl:flex-row">
      <aside className="xl:w-56 shrink-0 border-b xl:border-b-0 xl:border-r border-[var(--console-line)] bg-[var(--console-canvas)] p-4 space-y-3">
        <label
          className="block text-xs font-medium text-[var(--console-muted)]"
          htmlFor="contract-operation-search"
        >
          搜索接口
        </label>
        <input
          id="contract-operation-search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedId(null);
          }}
          placeholder="路径、方法、operationId 或摘要"
          className="w-full h-8 rounded-lg border border-[var(--console-line)] bg-white px-2 text-xs text-[var(--console-secondary)] placeholder:text-[var(--console-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--console-accent)]/30"
        />
        <div>
          <p className="text-xs font-medium text-[var(--console-muted)] mb-2">
            按 Tag 过滤
          </p>
          <div className="flex flex-wrap xl:flex-col gap-1.5">
            <button
              type="button"
              onClick={() => {
                setTag("");
                setSelectedId(null);
              }}
              aria-pressed={tag === ""}
              className={`text-left rounded-lg px-2 py-1.5 text-[11px] border transition-colors ${
                tag === ""
                  ? "bg-brand-600 text-white border-brand-600"
                  : "bg-white text-[var(--console-muted)] border-[var(--console-line)] hover:bg-[var(--console-sidebar)]"
              }`}
            >
              全部接口（{contract.operations.length}）
            </button>
            {contract.tags.map((entry) => (
              <button
                key={entry.name}
                type="button"
                onClick={() => {
                  setTag(entry.name);
                  setSelectedId(null);
                }}
                aria-pressed={tag === entry.name}
                className={`text-left rounded-lg px-2 py-1.5 text-[11px] border transition-colors ${
                  tag === entry.name
                    ? "bg-brand-600 text-white border-brand-600"
                    : "bg-white text-[var(--console-muted)] border-[var(--console-line)] hover:bg-[var(--console-sidebar)]"
                }`}
              >
                {entry.name}（{entry.operationCount}）
              </button>
            ))}
          </div>
        </div>
      </aside>
      <div className="xl:w-80 shrink-0 border-b xl:border-b-0 xl:border-r border-[var(--console-line)] bg-white">
        {visible.length === 0 ? (
          <div className="p-6">
            <ViewNoResults
              title="没有匹配的接口"
              hint="请调整搜索关键字或 Tag 过滤条件。"
              onReset={() => {
                setQuery("");
                setTag("");
                setSelectedId(null);
              }}
            />
          </div>
        ) : (
          <div className="divide-y divide-[var(--console-line)]">
            {groups.map((group) => (
              <section key={group.tag} className="py-3">
                <h3 className="px-4 text-[11px] font-semibold uppercase tracking-wide text-[var(--console-muted)]">
                  {group.tag}
                </h3>
                <ul className="mt-1">
                  {group.operations.map((operation) => {
                    const key = operationKey(operation);
                    const isActive = operationKey(active) === key;
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(key)}
                          aria-current={isActive ? "true" : undefined}
                          className={`w-full text-left px-4 py-2 flex items-start gap-2 transition-colors ${
                            isActive
                              ? "bg-brand-50/70"
                              : "hover:bg-[var(--console-hover)]"
                          }`}
                        >
                          <MethodBadge method={operation.method} />
                          <span className="min-w-0">
                            <span className="block truncate text-xs font-medium text-[var(--console-secondary)]">
                              {operation.path}
                            </span>
                            <span className="block truncate text-[11px] text-[var(--console-muted)]">
                              {operation.summary ??
                                operation.operationId ??
                                "未命名操作"}
                            </span>
                          </span>
                          {operation.deprecated && (
                            <span className="ml-auto shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                              已弃用
                            </span>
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
      </div>
      <div className="flex-1 min-w-0 p-5 bg-[var(--console-canvas)]">
        {active ? (
          <OperationDetail contract={contract} operation={active} />
        ) : (
          <p className="text-xs text-[var(--console-muted)]">
            选择左侧接口查看请求参数与响应。
          </p>
        )}
      </div>
    </div>
  );
}

function OperationDetail({
  contract,
  operation,
}: {
  contract: ApiDefinitionContract;
  operation: ApiContractOperation;
}) {
  const effective = effectiveSecurity(operation, contract.security);
  return (
    <article className="space-y-5">
      <header className="space-y-2">
        <div className="flex items-center gap-2">
          <MethodBadge method={operation.method} />
          <span className="text-sm font-semibold text-[var(--console-ink)] break-all">
            {operation.path}
          </span>
          {operation.deprecated && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700">
              已弃用
            </span>
          )}
        </div>
        <p className="text-sm text-[var(--console-secondary)]">
          {operation.summary ?? "—"}
        </p>
        {operation.description && (
          <p className="text-xs text-[var(--console-muted)] leading-relaxed">
            {operation.description}
          </p>
        )}
        <p className="text-[11px] text-[var(--console-muted)]">
          operationId：{operation.operationId ?? "（未声明）"} · 安全：
          {securityLabel(operation, contract.security)}
        </p>
      </header>

      <section aria-labelledby="operation-parameters">
        <h4
          id="operation-parameters"
          className="text-xs font-semibold text-[var(--console-muted)] mb-2"
        >
          请求参数（{operation.parameters.length}）
        </h4>
        {operation.parameters.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            该操作未声明参数。
          </p>
        ) : (
          <div className="overflow-x-auto console-panel">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
                <tr>
                  <th className="text-left font-medium px-3 py-2">名称</th>
                  <th className="text-left font-medium px-3 py-2">位置</th>
                  <th className="text-left font-medium px-3 py-2">类型</th>
                  <th className="text-left font-medium px-3 py-2">必填</th>
                  <th className="text-left font-medium px-3 py-2">说明</th>
                </tr>
              </thead>
              <tbody>
                {operation.parameters.map((parameter) => (
                  <tr
                    key={`${parameter.in}-${parameter.name}`}
                    className="border-t border-[var(--console-line)]"
                  >
                    <td className="px-3 py-2 font-medium text-[var(--console-secondary)]">
                      {parameter.name}
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
                      {parameter.in}
                    </td>
                    <td className="px-3 py-2">
                      <TypePill
                        type={typeLabel(parameter.schema)}
                        nullable={parameter.schema.nullable}
                      />
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
                      {parameter.required ? "是" : "否"}
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
                      {parameter.description ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="operation-request-body">
        <h4
          id="operation-request-body"
          className="text-xs font-semibold text-[var(--console-muted)] mb-2"
        >
          请求体
        </h4>
        {!operation.requestBody ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            该操作无请求体。
          </p>
        ) : (
          <div className="console-panel p-3 text-xs text-[var(--console-muted)] space-y-1">
            <p>
              {operation.requestBody.required ? "必填" : "可选"} ·{" "}
              {operation.requestBody.contentTypes.join(", ") ||
                "未声明 Content-Type"}
            </p>
            <p className="text-[var(--console-muted)]">
              Schema：
              <TypePill
                type={typeLabel(operation.requestBody.schema)}
                nullable={operation.requestBody.schema.nullable}
              />
            </p>
            {operation.requestBody.description && (
              <p className="text-[11px] text-[var(--console-muted)]">
                {operation.requestBody.description}
              </p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="operation-responses">
        <h4
          id="operation-responses"
          className="text-xs font-semibold text-[var(--console-muted)] mb-2"
        >
          响应（{operation.responses.length}）
        </h4>
        {operation.responses.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            该操作未声明响应。
          </p>
        ) : (
          <div className="overflow-x-auto console-panel">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
                <tr>
                  <th className="text-left font-medium px-3 py-2">状态</th>
                  <th className="text-left font-medium px-3 py-2">说明</th>
                  <th className="text-left font-medium px-3 py-2">
                    Content-Type
                  </th>
                  <th className="text-left font-medium px-3 py-2">Schema</th>
                </tr>
              </thead>
              <tbody>
                {operation.responses.map((response) => (
                  <tr
                    key={response.status}
                    className="border-t border-[var(--console-line)]"
                  >
                    <td className="px-3 py-2 font-mono text-[var(--console-secondary)]">
                      {response.status}
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
                      {response.description ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-[var(--console-muted)]">
                      {response.contentTypes.join(", ") || "—"}
                    </td>
                    <td className="px-3 py-2">
                      <TypePill
                        type={typeLabel(response.schema)}
                        nullable={response.schema.nullable}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="operation-security">
        <h4
          id="operation-security"
          className="text-xs font-semibold text-[var(--console-muted)] mb-2"
        >
          安全要求
        </h4>
        <div className="console-panel p-3 text-xs text-[var(--console-muted)]">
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
                  <span className="text-[var(--console-muted)]">
                    {index + 1}.
                  </span>
                  <span>{requirementLabel(requirement)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-[var(--console-muted)]">
            {effective.source === "operation"
              ? "来源：操作显式声明（覆盖 root）。"
              : "来源：操作未声明 security，继承 root。"}
          </p>
        </div>
      </section>
    </article>
  );
}

function TypePill({ type, nullable }: { type: string; nullable: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-mono text-[11px] text-[var(--console-secondary)]">
        {type}
      </span>
      {nullable && (
        <span className="text-[10px] text-[var(--console-accent)] bg-[var(--console-selected)] border border-[var(--console-selection-line)] rounded px-1">
          null
        </span>
      )}
    </span>
  );
}

function operationKey(operation: ApiContractOperation): string {
  return `${operation.method} ${operation.path}`;
}
