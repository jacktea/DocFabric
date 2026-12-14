import { useEffect, useMemo, useState } from "react";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import type { ApiDefinitionContract } from "../../services/apiContractTypes.ts";
import type { ContractTab } from "./apiContract.ts";
import { type ViewError, viewErrorFrom } from "../common/listStates.ts";
import { ApiContractOperationsTab } from "./ApiContractOperationsTab.tsx";
import { ApiContractSchemasTab } from "./ApiContractSchemasTab.tsx";
import { ApiContractSecurityTab } from "./ApiContractSecurityTab.tsx";
import { Alert, AlertDescription, AlertTitle } from "@docfabric/ui";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";

interface ReaderRevision {
  revision: number;
  apiVersion: string;
  validationState: string;
}

/**
 * P6-T004 & ADR-075 契约阅读与管理端调试外壳：固定 Revision、切换修订重新拉取、
 * 接口/模型跨页签联动，以及管理端受控 Try-It 代理执行。
 */
export function ApiContractReader({
  service,
  apiDefinitionId,
  tab,
  latestRevision,
  onNavigateTab,
}: {
  service: ApiDefinitionService;
  apiDefinitionId: string;
  tab: ContractTab;
  latestRevision: number | null;
  onNavigateTab?: (tab: ContractTab) => void;
}) {
  const [revisions, setRevisions] = useState<ReaderRevision[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [contract, setContract] = useState<ApiDefinitionContract | null>(null);
  const [error, setError] = useState<ViewError | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryToken, setRetryToken] = useState(0);
  const [selectedOperationKey, setSelectedOperationKey] = useState<
    string | null
  >(null);
  const [selectedSchemaName, setSelectedSchemaName] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setRevisions(null);
    setSelected(null);
    setContract(null);
    setError(null);
    setLoading(true);
    void (async () => {
      try {
        // Cursor-complete revision history: an API contract with >50 revisions
        // must still expose every selectable revision (P8-T017).
        const all = [];
        let cursor: string | undefined;
        do {
          const page = await service.listApiDefinitionRevisions(
            apiDefinitionId,
            { limit: 100, cursor },
          );
          all.push(...page.items);
          if (!page.nextCursor || page.nextCursor === cursor) break;
          cursor = page.nextCursor;
        } while (cursor);
        if (cancelled) return;
        const items = all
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
      } catch (err: unknown) {
        if (!cancelled) {
          setError(viewErrorFrom(err));
          setLoading(false);
        }
      }
    })();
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
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="契约读取失败"
        primaryAction={{
          label: "重试加载",
          onClick: () => setRetryToken((token) => token + 1),
        }}
      />
    );
  }
  if (loading) {
    return <AsyncState state="loading" loadingLabel="正在读取只读契约…" />;
  }
  if (revisions === null || revisions.length === 0) {
    return (
      <div className="py-10 text-center" role="status">
        <p className="text-sm font-medium text-muted-foreground">
          尚无可用修订
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          导入 OpenAPI 文档后即可查看接口、数据模型与安全方案。
        </p>
      </div>
    );
  }
  if (!contract) {
    return <AsyncState state="loading" loadingLabel="正在读取只读契约…" />;
  }

  const selectedRevision = revisionOptions.find(
    (entry) => entry.revision === selected,
  );

  return (
    <section aria-label="只读契约阅读" className="flex min-w-0 flex-1 flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3">
        <label
          htmlFor="contract-revision"
          className="text-[11px] font-medium text-muted-foreground"
        >
          当前选定修订
        </label>
        <SelectControl
          id="contract-revision"
          value={selected !== null ? String(selected) : ""}
          onChange={(next) => setSelected(Number(next))}
          options={revisionOptions.map((entry) => ({
            value: String(entry.revision),
            label: `定义修订 #${entry.revision} · ${entry.apiVersion}`,
          }))}
        />
        {selectedRevision && selectedRevision.validationState !== "valid" && (
          <StatusBadge tone="warning" className="text-[11px]">
            该修订验证状态：{selectedRevision.validationState}
          </StatusBadge>
        )}
        <StatusBadge tone="accent" className="text-[11px]">
          契约快照 · OpenAPI {contract.openapiVersion}
        </StatusBadge>
        <span className="text-[11px] text-muted-foreground">
          支持管理端在线代理调试（Try It）· 调试凭据仅存当前会话内存不落库
        </span>
      </div>
      {contract.unresolvedReferences.length > 0 && (
        <Alert variant="warning" className="mb-3" role="status">
          <AlertTitle>
            {contract.unresolvedReferences.length}{" "}
            个未解析引用（只读展示，不阻塞其他修订）
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-1 space-y-0.5">
              {contract.unresolvedReferences.map((entry) => (
                <li key={`${entry.path}-${entry.ref}`} className="text-[11px]">
                  {entry.path} → {entry.ref}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {tab === "operations" && (
        <ApiContractOperationsTab
          contract={contract}
          apiDefinitionId={apiDefinitionId}
          revision={selected ?? contract.revision}
          service={service}
          selectedOperationKey={selectedOperationKey}
          onSelectOperationKey={setSelectedOperationKey}
          onOpenSchemaTab={
            onNavigateTab
              ? (schemaName) => {
                  setSelectedSchemaName(schemaName);
                  onNavigateTab("schemas");
                }
              : undefined
          }
        />
      )}
      {tab === "schemas" && (
        <ApiContractSchemasTab
          contract={contract}
          selectedSchemaName={selectedSchemaName}
          onSelectSchemaName={setSelectedSchemaName}
          onOpenOperationTab={
            onNavigateTab
              ? (opKey) => {
                  setSelectedOperationKey(opKey);
                  onNavigateTab("operations");
                }
              : undefined
          }
        />
      )}
      {tab === "security" && <ApiContractSecurityTab contract={contract} />}
    </section>
  );
}
