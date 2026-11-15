import { useEffect, useMemo, useState } from "react";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import type { ApiDefinitionContract } from "../../services/apiContractTypes.ts";
import type { ContractTab } from "./apiContract.ts";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { type ViewError, viewErrorFrom } from "../common/listStates.ts";
import { ApiContractOperationsTab } from "./ApiContractOperationsTab.tsx";
import { ApiContractSchemasTab } from "./ApiContractSchemasTab.tsx";
import { ApiContractSecurityTab } from "./ApiContractSecurityTab.tsx";

interface ReaderRevision {
  revision: number;
  apiVersion: string;
  validationState: string;
}

/**
 * P6-T004 只读契约阅读壳：固定 Revision、切换修订重新拉取、加载/错误/空态。
 * 不提供 Try It、密钥输入或运行时调用。
 */
export function ApiContractReader({
  service,
  apiDefinitionId,
  tab,
  latestRevision,
}: {
  service: ApiDefinitionService;
  apiDefinitionId: string;
  tab: ContractTab;
  latestRevision: number | null;
}) {
  const [revisions, setRevisions] = useState<ReaderRevision[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [contract, setContract] = useState<ApiDefinitionContract | null>(null);
  const [error, setError] = useState<ViewError | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setRevisions(null);
    setSelected(null);
    setContract(null);
    setError(null);
    setLoading(true);
    service
      .listApiDefinitionRevisions(apiDefinitionId, { limit: 50 })
      .then((page) => {
        if (cancelled) {
          return;
        }
        const items = page.items
          .map((item) => ({
            revision: item.revision,
            apiVersion: item.apiVersion,
            validationState: item.validationState,
          }))
          .sort((left, right) => right.revision - left.revision);
        setRevisions(items);
        const initial =
          latestRevision !== null &&
          items.some((entry) => entry.revision === latestRevision)
            ? latestRevision
            : (items[0]?.revision ?? null);
        setSelected(initial);
        if (initial === null) {
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(viewErrorFrom(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [service, apiDefinitionId, latestRevision, retryToken]);

  useEffect(() => {
    if (selected === null) {
      return;
    }
    let cancelled = false;
    setContract(null);
    setError(null);
    setLoading(true);
    service
      .getApiDefinitionContract(apiDefinitionId, selected)
      .then((value) => {
        if (!cancelled) {
          setContract(value);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(viewErrorFrom(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [service, apiDefinitionId, selected, retryToken]);

  const revisionOptions = useMemo(() => revisions ?? [], [revisions]);

  if (error) {
    return (
      <ViewErrorState
        error={error}
        title="契约读取失败"
        onRetry={() => setRetryToken((token) => token + 1)}
      />
    );
  }
  if (loading) {
    return <ViewSkeleton label="正在读取只读契约…" variant="compact" />;
  }
  if (revisions === null || revisions.length === 0) {
    return (
      <div className="p-10 text-center" role="status">
        <p className="text-sm font-medium text-[var(--console-muted)]">
          尚无可用修订
        </p>
        <p className="text-xs text-[var(--console-muted)] mt-1">
          导入 OpenAPI 文档后即可查看接口、数据模型与安全方案。
        </p>
      </div>
    );
  }
  if (!contract) {
    return <ViewSkeleton label="正在读取只读契约…" variant="compact" />;
  }

  const selectedRevision = revisionOptions.find(
    (entry) => entry.revision === selected,
  );

  return (
    <section aria-label="只读契约阅读" className="flex-1 min-w-0 flex flex-col">
      <div className="console-panel mb-3 flex flex-wrap items-center gap-3 px-4 py-3">
        <label
          htmlFor="contract-revision"
          className="text-[11px] font-medium text-[var(--console-muted)]"
        >
          当前选定修订
        </label>
        <select
          id="contract-revision"
          value={selected ?? ""}
          onChange={(event) => setSelected(Number(event.target.value))}
          className="h-8 rounded-lg border border-[var(--console-control-line)] bg-white px-2 text-xs text-[var(--console-secondary)] focus:border-[var(--console-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--console-accent)]/20"
        >
          {revisionOptions.map((entry) => (
            <option key={entry.revision} value={entry.revision}>
              定义修订 #{entry.revision} · {entry.apiVersion}
            </option>
          ))}
        </select>
        {selectedRevision && selectedRevision.validationState !== "valid" && (
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
            该修订验证状态：{selectedRevision.validationState}
          </span>
        )}
        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--console-selected)] text-[var(--console-accent)] border border-[var(--console-selection-line)]">
          只读契约快照 · OpenAPI {contract.openapiVersion}
        </span>
        <span className="text-[11px] text-[var(--console-muted)]">
          不提供 Try It、密钥输入或运行时调用保证。
        </span>
      </div>
      {contract.unresolvedReferences.length > 0 && (
        <div
          role="status"
          className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3"
        >
          <p className="text-xs font-semibold text-amber-800">
            {contract.unresolvedReferences.length}{" "}
            个未解析引用（只读展示，不阻塞其他修订）
          </p>
          <ul className="mt-1 space-y-0.5">
            {contract.unresolvedReferences.map((entry) => (
              <li
                key={`${entry.path}-${entry.ref}`}
                className="text-[11px] text-amber-700"
              >
                {entry.path} → {entry.ref}
              </li>
            ))}
          </ul>
        </div>
      )}
      {tab === "operations" && <ApiContractOperationsTab contract={contract} />}
      {tab === "schemas" && <ApiContractSchemasTab contract={contract} />}
      {tab === "security" && <ApiContractSecurityTab contract={contract} />}
    </section>
  );
}
