import { useMemo, useState } from "react";
import type {
  ApiContractOperation,
  ApiContractSecurityScheme,
  ApiDefinitionContract,
} from "../../services/apiContractTypes.ts";
import {
  SECURITY_RULES,
  effectiveSecurity,
  requirementLabel,
} from "./apiContract.ts";

/** P6-T004 安全方案阅读：方案详情、OAuth2 flows/scopes 与准确组合语义。 */
export function ApiContractSecurityTab({
  contract,
}: {
  contract: ApiDefinitionContract;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const active =
    contract.securitySchemes.find((scheme) => scheme.name === selected) ??
    contract.securitySchemes[0] ??
    null;
  const usage = useMemo(() => schemeUsage(contract), [contract]);

  return (
    <div className="console-panel flex-1 min-w-0 flex flex-col overflow-hidden lg:flex-row">
      <aside className="lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--console-line)] bg-[var(--console-canvas)] p-4 space-y-2">
        <p className="text-xs font-medium text-[var(--console-muted)]">
          安全方案
        </p>
        {contract.securitySchemes.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            该修订未声明安全方案。
          </p>
        ) : (
          <ul className="space-y-1">
            {contract.securitySchemes.map((scheme) => (
              <li key={scheme.name}>
                <button
                  type="button"
                  onClick={() => setSelected(scheme.name)}
                  aria-current={
                    active?.name === scheme.name ? "true" : undefined
                  }
                  className={`w-full text-left rounded-lg border px-2.5 py-2 transition-colors ${
                    active?.name === scheme.name
                      ? "border-brand-200 bg-brand-50/70"
                      : "border-transparent hover:bg-white"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-[var(--console-secondary)]">
                      {scheme.name}
                    </span>
                    {scheme.deprecated && (
                      <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                        已弃用
                      </span>
                    )}
                  </span>
                  <span className="block text-[11px] text-[var(--console-muted)]">
                    {scheme.type}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="flex-1 min-w-0 p-5 bg-[var(--console-canvas)] space-y-5">
        {active && (
          <SchemeDetail
            scheme={active}
            operations={usage.get(active.name) ?? []}
            contract={contract}
          />
        )}
        <section className="console-panel p-4">
          <h4 className="text-xs font-semibold text-[var(--console-muted)] mb-2">
            root security（OR 组合）
          </h4>
          {contract.security.length === 0 ? (
            <p className="text-[11px] text-[var(--console-muted)]">
              root 未声明鉴权，除操作显式覆盖外均为匿名。
            </p>
          ) : (
            <ul className="space-y-1">
              {contract.security.map((requirement, index) => (
                <li
                  key={index}
                  className="text-[11px] text-[var(--console-muted)]"
                >
                  第 {index + 1} 组（AND）：{requirementLabel(requirement)}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="console-panel p-4">
          <h4 className="text-xs font-semibold text-[var(--console-muted)] mb-2">
            安全组合逻辑规范
          </h4>
          <ul className="space-y-1.5">
            {SECURITY_RULES.map((rule) => (
              <li
                key={rule}
                className="flex items-start gap-2 text-[11px] text-[var(--console-muted)]"
              >
                <span className="text-brand-600">•</span>
                {rule}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-[var(--console-muted)]">
            本页只解释契约语义，不提供 Try
            It、密钥输入、真实鉴权或运行时调用保证。
          </p>
        </section>
      </div>
    </div>
  );
}

function SchemeDetail({
  scheme,
  operations,
  contract,
}: {
  scheme: ApiContractSecurityScheme;
  operations: ApiContractOperation[];
  contract: ApiDefinitionContract;
}) {
  return (
    <article className="space-y-3">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--console-ink)]">
            {scheme.name}
          </h3>
          <span className="rounded-full border border-[var(--console-line)] bg-white px-2 py-0.5 text-[10px] text-[var(--console-muted)]">
            {scheme.type}
          </span>
          {scheme.deprecated && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700">
              已弃用
            </span>
          )}
        </div>
        {scheme.description && (
          <p className="text-xs text-[var(--console-muted)] leading-relaxed">
            {scheme.description}
          </p>
        )}
      </header>

      {scheme.type === "http" && (
        <p className="text-[11px] text-[var(--console-muted)]">
          HTTP scheme：<span className="font-mono">{scheme.scheme ?? "—"}</span>
          {scheme.bearerFormat && (
            <>
              {" "}
              · Bearer format：
              <span className="font-mono">{scheme.bearerFormat}</span>
            </>
          )}
        </p>
      )}
      {scheme.type === "apiKey" && (
        <p className="text-[11px] text-[var(--console-muted)]">
          API Key：<span className="font-mono">{scheme.paramName ?? "—"}</span>
          ，位置 {scheme.in ?? "—"}
        </p>
      )}
      {scheme.type === "openIdConnect" && (
        <p className="text-[11px] text-[var(--console-muted)] break-all">
          OpenID Connect URL：{scheme.openIdConnectUrl ?? "—"}
        </p>
      )}

      {scheme.flows.length > 0 && (
        <div className="overflow-x-auto console-panel">
          <table className="min-w-full text-xs">
            <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
              <tr>
                <th className="text-left font-medium px-3 py-2">Flow</th>
                <th className="text-left font-medium px-3 py-2">
                  Authorization URL
                </th>
                <th className="text-left font-medium px-3 py-2">Token URL</th>
                <th className="text-left font-medium px-3 py-2">Scopes</th>
              </tr>
            </thead>
            <tbody>
              {scheme.flows.map((flow) => (
                <tr
                  key={flow.name}
                  className="border-t border-[var(--console-line)] align-top"
                >
                  <td className="px-3 py-2 font-mono text-[var(--console-secondary)]">
                    {flow.name}
                  </td>
                  <td className="px-3 py-2 text-[var(--console-muted)] break-all">
                    {flow.authorizationUrl ?? "—"}
                  </td>
                  <td className="px-3 py-2 text-[var(--console-muted)] break-all">
                    {flow.tokenUrl ?? "—"}
                  </td>
                  <td className="px-3 py-2">
                    {flow.scopes.length === 0 ? (
                      <span className="text-[var(--console-muted)]">—</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {flow.scopes.map((scope) => (
                          <li
                            key={scope.name}
                            className="text-[11px] text-[var(--console-muted)]"
                          >
                            <span className="font-mono">{scope.name}</span>
                            {scope.description ? `：${scope.description}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="console-panel p-3">
        <h4 className="text-xs font-semibold text-[var(--console-muted)] mb-1">
          使用该方案的接口（{operations.length}）
        </h4>
        {operations.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            没有接口引用该安全方案。
          </p>
        ) : (
          <ul className="space-y-1">
            {operations.map((operation) => (
              <li
                key={`${operation.method} ${operation.path}`}
                className="text-[11px] text-[var(--console-muted)]"
              >
                {operation.method} {operation.path}
                <span className="text-[var(--console-muted)]">
                  {" "}
                  ·{" "}
                  {requirementLabel(
                    effectiveSecurity(
                      operation,
                      contract.security,
                    ).requirements.find(
                      (requirement) => scheme.name in requirement,
                    ) ?? {},
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

function schemeUsage(
  contract: ApiDefinitionContract,
): Map<string, ApiContractOperation[]> {
  const usage = new Map<string, ApiContractOperation[]>();
  for (const operation of contract.operations) {
    const effective = effectiveSecurity(operation, contract.security);
    for (const requirement of effective.requirements) {
      for (const name of Object.keys(requirement)) {
        usage.set(name, [...(usage.get(name) ?? []), operation]);
      }
    }
  }
  return usage;
}
