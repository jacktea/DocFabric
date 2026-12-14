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
import { StatusBadge } from "../patterns/index.ts";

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
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:flex-row">
      <aside className="shrink-0 space-y-2 border-b border-border bg-muted/30 p-4 lg:w-64 lg:border-b-0 lg:border-r">
        <p className="text-xs font-medium text-muted-foreground">安全方案</p>
        {contract.securitySchemes.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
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
                  className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active?.name === scheme.name
                      ? "border-primary/30 bg-accent"
                      : "border-transparent hover:bg-muted/60"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-secondary-foreground">
                      {scheme.name}
                    </span>
                    {scheme.deprecated && (
                      <StatusBadge
                        tone="warning"
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                      >
                        已弃用
                      </StatusBadge>
                    )}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {scheme.type}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="min-w-0 flex-1 space-y-5 p-5">
        {active && (
          <SchemeDetail
            scheme={active}
            operations={usage.get(active.name) ?? []}
            contract={contract}
          />
        )}
        <section className="rounded-xl border border-border p-4">
          <h4 className="mb-2 text-xs font-semibold text-muted-foreground">
            root security（OR 组合）
          </h4>
          {contract.security.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              root 未声明鉴权，除操作显式覆盖外均为匿名。
            </p>
          ) : (
            <ul className="space-y-1">
              {contract.security.map((requirement, index) => (
                <li key={index} className="text-[11px] text-muted-foreground">
                  第 {index + 1} 组（AND）：{requirementLabel(requirement)}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border border-border p-4">
          <h4 className="mb-2 text-xs font-semibold text-muted-foreground">
            安全组合逻辑规范
          </h4>
          <ul className="space-y-1.5">
            {SECURITY_RULES.map((rule) => (
              <li
                key={rule}
                className="flex items-start gap-2 text-[11px] text-muted-foreground"
              >
                <span className="text-primary">•</span>
                {rule}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-muted-foreground">
            本页只静态解释契约语义（不提供 Try
            It、密钥输入、真实鉴权或运行时调用保证）；如需在线调试请求，请前往「接口」页签使用受控代理。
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
          <h3 className="text-sm font-semibold text-foreground">
            {scheme.name}
          </h3>
          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
            {scheme.type}
          </span>
          {scheme.deprecated && (
            <StatusBadge
              tone="warning"
              className="rounded-full px-2 py-0.5 text-[10px]"
            >
              已弃用
            </StatusBadge>
          )}
        </div>
        {scheme.description && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {scheme.description}
          </p>
        )}
      </header>

      {scheme.type === "http" && (
        <p className="text-[11px] text-muted-foreground">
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
        <p className="text-[11px] text-muted-foreground">
          API Key：<span className="font-mono">{scheme.paramName ?? "—"}</span>
          ，位置 {scheme.in ?? "—"}
        </p>
      )}
      {scheme.type === "openIdConnect" && (
        <p className="break-all text-[11px] text-muted-foreground">
          OpenID Connect URL：{scheme.openIdConnectUrl ?? "—"}
        </p>
      )}

      {scheme.flows.length > 0 && (
        <div
          tabIndex={0}
          className="overflow-x-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
        >
          <table className="min-w-full text-xs">
            <thead className="bg-muted/60 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Flow</th>
                <th className="px-3 py-2 text-left font-medium">
                  Authorization URL
                </th>
                <th className="px-3 py-2 text-left font-medium">Token URL</th>
                <th className="px-3 py-2 text-left font-medium">Scopes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border align-top">
              {scheme.flows.map((flow) => (
                <tr key={flow.name}>
                  <td className="px-3 py-2 font-mono text-secondary-foreground">
                    {flow.name}
                  </td>
                  <td className="break-all px-3 py-2 text-muted-foreground">
                    {flow.authorizationUrl ?? "—"}
                  </td>
                  <td className="break-all px-3 py-2 text-muted-foreground">
                    {flow.tokenUrl ?? "—"}
                  </td>
                  <td className="px-3 py-2">
                    {flow.scopes.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {flow.scopes.map((scope) => (
                          <li
                            key={scope.name}
                            className="text-[11px] text-muted-foreground"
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

      <section className="rounded-xl border border-border p-3">
        <h4 className="mb-1 text-xs font-semibold text-muted-foreground">
          使用该方案的接口（{operations.length}）
        </h4>
        {operations.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            没有接口引用该安全方案。
          </p>
        ) : (
          <ul className="space-y-1">
            {operations.map((operation) => (
              <li
                key={`${operation.method} ${operation.path}`}
                className="text-[11px] text-muted-foreground"
              >
                {operation.method} {operation.path}
                <span className="text-muted-foreground">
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
