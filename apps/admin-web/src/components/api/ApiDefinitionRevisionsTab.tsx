import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
  CoreApiDefinitionRevision,
  CoreApiDefinitionRevisionSummary,
} from "../../services/apiDefinitionService.ts";
import {
  formatBytes,
  formatDateTime,
  formatDelta,
  revisionDiff,
  revisionSummaryMatchesDetail,
  totalDiagnostics,
  validationLabel,
} from "./apiDefinitionList.ts";
import {
  StatsDeltaLine,
  StatsLine,
  ValidationChip,
} from "./ApiDefinitionChips.tsx";
import { ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

interface ApiDefinitionRevisionsTabProps {
  definition: CoreApiDefinition;
  service: ApiDefinitionService;
  writable: boolean;
  refreshToken: number;
  onImportRequested: () => void;
}

/**
 * 修订历史与验证（原型 af237d437d9c4e8eab235e17cafc5371）。
 * 差异只使用 RevisionSummary 的存储统计，不重新解析文档；端点级 diff 留给
 * P6-T004 的规范化模型。
 */
export function ApiDefinitionRevisionsTab({
  definition,
  service,
  writable,
  refreshToken,
  onImportRequested,
}: ApiDefinitionRevisionsTabProps) {
  const [revisions, setRevisions] = useState<
    CoreApiDefinitionRevisionSummary[]
  >([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<ViewError | null>(null);
  const [onlyValid, setOnlyValid] = useState(false);
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [detail, setDetail] = useState<CoreApiDefinitionRevision | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const detailSequence = useRef(0);

  const load = async (cursor?: string, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setLoadError(null);
    try {
      const page = await service.listApiDefinitionRevisions(
        definition.apiDefinitionId,
        { limit: 20, cursor },
      );
      setRevisions((prev) => (append ? [...prev, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      if (!append) {
        setSelectedRevision(
          page.items.find(
            (item) => item.revision === definition.latestRevision?.revision,
          )?.revision ??
            page.items[0]?.revision ??
            null,
        );
      }
    } catch (err) {
      setLoadError(viewErrorFrom(err));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definition.apiDefinitionId, refreshToken]);

  useEffect(() => {
    if (selectedRevision === null) {
      setDetail(null);
      return;
    }
    const sequence = detailSequence.current + 1;
    detailSequence.current = sequence;
    setDetailLoading(true);
    setDetailError(null);
    void service
      .getApiDefinitionRevision(definition.apiDefinitionId, selectedRevision)
      .then((result) => {
        if (detailSequence.current === sequence) setDetail(result);
      })
      .catch((err) => {
        if (detailSequence.current === sequence) {
          setDetail(null);
          setDetailError((err as Error).message);
        }
      })
      .finally(() => {
        if (detailSequence.current === sequence) setDetailLoading(false);
      });
  }, [definition.apiDefinitionId, selectedRevision, service, refreshToken]);

  const visibleRevisions = useMemo(
    () =>
      onlyValid
        ? revisions.filter((r) => r.validationState === "valid")
        : revisions,
    [revisions, onlyValid],
  );

  useEffect(() => {
    if (
      selectedRevision !== null &&
      !visibleRevisions.some((item) => item.revision === selectedRevision)
    ) {
      setSelectedRevision(visibleRevisions[0]?.revision ?? null);
    }
  }, [visibleRevisions, selectedRevision]);
  const selectedSummary = useMemo(
    () => revisions.find((r) => r.revision === selectedRevision) ?? null,
    [revisions, selectedRevision],
  );
  const olderRevisions = useMemo(
    () =>
      revisions.filter(
        (r) => selectedRevision !== null && r.revision < selectedRevision,
      ),
    [revisions, selectedRevision],
  );

  useEffect(() => {
    setBaseRevision(olderRevisions[0]?.revision ?? null);
  }, [selectedRevision, olderRevisions]);

  const baseSummary = useMemo(
    () => olderRevisions.find((r) => r.revision === baseRevision) ?? null,
    [olderRevisions, baseRevision],
  );
  const summaryMatches =
    selectedSummary && detail
      ? revisionSummaryMatchesDetail(selectedSummary, detail)
      : null;
  const diff =
    summaryMatches === false
      ? null
      : revisionDiff(baseSummary, selectedSummary);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(280px,360px)_1fr]">
      <section className="console-panel">
        <div className="px-4 py-3 border-b border-[var(--console-line)] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-[var(--console-ink)]">
              契约修订历史
            </h2>
            <p className="text-[10px] text-[var(--console-muted)] mt-0.5">
              共 {definition.revisionCount} 次导入
            </p>
          </div>
          {writable && (
            <button
              type="button"
              className="console-button console-button-primary text-[11px]"
              onClick={onImportRequested}
            >
              + 导入新修订
            </button>
          )}
        </div>
        <div className="px-4 py-2 border-b border-[var(--console-line)] flex items-center gap-2 text-[11px]">
          <button
            type="button"
            aria-pressed={!onlyValid}
            className={`rounded-full border px-2 py-0.5 ${
              !onlyValid
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-[var(--console-line)] text-[var(--console-muted)]"
            }`}
            onClick={() => setOnlyValid(false)}
          >
            全部状态
          </button>
          <button
            type="button"
            aria-pressed={onlyValid}
            className={`rounded-full border px-2 py-0.5 ${
              onlyValid
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-[var(--console-line)] text-[var(--console-muted)]"
            }`}
            onClick={() => setOnlyValid(true)}
          >
            仅有效
          </button>
        </div>

        {loading ? (
          <ViewSkeleton label="正在加载修订…" variant="compact" />
        ) : loadError ? (
          <div role="alert" className="p-4 text-[11px] text-rose-700">
            修订加载失败：
            {loadError.err instanceof Error
              ? loadError.err.message
              : String(loadError.err)}
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => void load()}
            >
              重试
            </button>
          </div>
        ) : visibleRevisions.length === 0 ? (
          <div className="p-6 text-center">
            <p className="text-xs text-[var(--console-muted)]">
              {onlyValid ? "没有有效修订。" : "尚无修订。"}
            </p>
            {writable && !onlyValid && (
              <button
                type="button"
                className="mt-2 text-[11px] text-brand-700 font-medium"
                onClick={onImportRequested}
              >
                导入首个修订
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--console-line)] max-h-[520px] overflow-auto">
            {visibleRevisions.map((item) => {
              const selected = item.revision === selectedRevision;
              return (
                <li key={item.revision}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    className={`w-full text-left px-4 py-2.5 transition-colors hover:bg-[var(--console-hover)] ${
                      selected
                        ? "bg-[var(--console-selected)] shadow-[inset_2px_0_var(--console-accent)]"
                        : ""
                    }`}
                    onClick={() => setSelectedRevision(item.revision)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--console-ink)]">
                        #{item.revision}
                      </span>
                      <ValidationChip state={item.validationState} />
                    </div>
                    <div className="text-[11px] text-[var(--console-muted)] mt-0.5 font-mono">
                      API {item.apiVersion} · OpenAPI {item.openapiVersion}
                    </div>
                    <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                      <StatsLine stats={item.stats} />
                    </div>
                    <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                      {formatDateTime(item.createdAt)} · {item.importedBy}
                    </div>
                    {item.validationState === "invalid" && (
                      <div className="text-[10px] text-rose-600 mt-1">
                        非阻塞无效修订：保留为历史凭证，不可用于发布。
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor && (
          <div className="px-4 py-2 border-t border-[var(--console-line)] text-center">
            <button
              type="button"
              disabled={loadingMore}
              className="text-[11px] text-[var(--console-muted)] underline disabled:opacity-50"
              onClick={() => void load(nextCursor, true)}
            >
              {loadingMore ? "正在加载…" : "加载更多修订"}
            </button>
          </div>
        )}
      </section>

      <section className="space-y-3 min-w-0">
        {selectedRevision === null ? (
          <EmptyRevisionDetail
            writable={writable}
            onImportRequested={onImportRequested}
          />
        ) : detailLoading ? (
          <div className="console-panel">
            <ViewSkeleton label="正在加载修订详情…" variant="compact" />
          </div>
        ) : detailError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
          >
            修订详情加载失败：{detailError}
          </div>
        ) : detail ? (
          <>
            <RevisionDetailCard
              detail={detail}
              summaryMatches={summaryMatches}
            />
            <RevisionCompareCard
              selectedSummary={selectedSummary}
              baseSummary={baseSummary}
              olderRevisions={olderRevisions}
              baseRevision={baseRevision}
              onBaseRevisionChange={setBaseRevision}
              diff={diff}
            />
            <details className="console-panel">
              <summary className="px-4 py-2.5 text-xs font-medium text-[var(--console-secondary)] cursor-pointer">
                查看原始文档（{formatBytes(detail.byteSize)}）
              </summary>
              <pre className="max-h-[420px] overflow-auto border-t border-[var(--console-line)] bg-[var(--console-canvas)] p-4 text-[11px] leading-relaxed text-[var(--console-secondary)]">
                {detail.document}
              </pre>
            </details>
          </>
        ) : null}
        {writable && (
          <p className="text-[10px] text-[var(--console-muted)]">
            提示：修订是不可变快照；导入不会改变既有修订或当前激活 Publication。
          </p>
        )}
      </section>
    </div>
  );
}

function EmptyRevisionDetail({
  writable,
  onImportRequested,
}: {
  writable: boolean;
  onImportRequested: () => void;
}) {
  return (
    <div className="console-panel p-8 text-center">
      <p className="text-sm font-medium text-[var(--console-secondary)]">
        尚无修订
      </p>
      <p className="text-[11px] text-[var(--console-muted)] mt-1">
        导入 OpenAPI 文档后，这里会显示不可变修订、验证结果与差异。
      </p>
      {writable && (
        <button
          type="button"
          className="mt-3 console-button console-button-primary text-xs"
          onClick={onImportRequested}
        >
          导入首个修订
        </button>
      )}
    </div>
  );
}

function RevisionDetailCard({
  detail,
  summaryMatches,
}: {
  detail: CoreApiDefinitionRevision;
  summaryMatches: boolean | null;
}) {
  return (
    <div className="console-panel">
      <div className="px-4 py-3 border-b border-[var(--console-line)] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold text-[var(--console-ink)]">
            修订 #{detail.revision} 详情
          </h2>
          <p className="text-[10px] text-[var(--console-muted)] mt-0.5">
            API {detail.apiVersion} · OpenAPI {detail.openapiVersion} ·{" "}
            {detail.sourceFormat.toUpperCase()}
          </p>
        </div>
        <ValidationChip
          state={detail.validation.state}
          validation={detail.validation}
        />
      </div>
      <div className="px-4 py-3 grid gap-2 sm:grid-cols-3 text-[11px]">
        <div>
          <div className="text-[var(--console-muted)]">接口规模</div>
          <div className="mt-0.5">
            <StatsLine stats={detail.stats} />
          </div>
        </div>
        <div>
          <div className="text-[var(--console-muted)]">文档大小</div>
          <div className="mt-0.5">{formatBytes(detail.byteSize)}</div>
        </div>
        <div>
          <div className="text-[var(--console-muted)]">导入</div>
          <div className="mt-0.5">
            {formatDateTime(detail.createdAt)} · {detail.importedBy}
          </div>
        </div>
      </div>
      {summaryMatches === false && (
        <div
          role="alert"
          className="mx-4 mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800"
        >
          修订摘要与精确详情不一致，已停止差异计算。请重新加载或报告契约问题。
        </div>
      )}
      <div className="px-4 pb-3">
        <div className="text-[10px] uppercase tracking-wide text-[var(--console-muted)] mb-1">
          本修订验证结果
        </div>
        {detail.validation.diagnostics.length === 0 ? (
          <p className="text-[11px] text-[var(--console-muted)]">
            无诊断信息。
          </p>
        ) : (
          <div className="rounded-lg border border-[var(--console-line)] overflow-hidden max-h-[260px] overflow-y-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
                <tr>
                  <th className="text-left font-medium px-2 py-1.5">级别</th>
                  <th className="text-left font-medium px-2 py-1.5">位置</th>
                  <th className="text-left font-medium px-2 py-1.5">消息</th>
                  <th className="text-left font-medium px-2 py-1.5">阻塞</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--console-line)]">
                {detail.validation.diagnostics.map((diagnostic, index) => (
                  <tr key={`${diagnostic.path}-${index}`}>
                    <td className="px-2 py-1.5">
                      <DiagnosticChip severity={diagnostic.severity} />
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[var(--console-muted)]">
                      {diagnostic.path}
                      {diagnostic.line
                        ? ` · ${diagnostic.line}:${diagnostic.column ?? 1}`
                        : ""}
                    </td>
                    <td className="px-2 py-1.5 text-[var(--console-secondary)]">
                      {diagnostic.message}
                    </td>
                    <td className="px-2 py-1.5 text-[var(--console-muted)]">
                      {diagnostic.blocking ? "是" : "否"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[10px] text-[var(--console-muted)] mt-1">
          共 {totalDiagnostics(detail.validation)} 条诊断；状态为 “
          {validationLabel(detail.validation.state)}”。
        </p>
      </div>
    </div>
  );
}

function RevisionCompareCard({
  selectedSummary,
  baseSummary,
  olderRevisions,
  baseRevision,
  onBaseRevisionChange,
  diff,
}: {
  selectedSummary: CoreApiDefinitionRevisionSummary | null;
  baseSummary: CoreApiDefinitionRevisionSummary | null;
  olderRevisions: CoreApiDefinitionRevisionSummary[];
  baseRevision: number | null;
  onBaseRevisionChange: (revision: number) => void;
  diff: ReturnType<typeof revisionDiff>;
}) {
  return (
    <div className="console-panel">
      <div className="px-4 py-3 border-b border-[var(--console-line)] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold text-[var(--console-ink)]">
            契约差异比对
          </h2>
          <p className="text-[10px] text-[var(--console-muted)] mt-0.5">
            {selectedSummary
              ? `修订 #${selectedSummary.revision}（API ${selectedSummary.apiVersion}）`
              : "修订详情"}
            {baseSummary
              ? ` 相对 修订 #${baseSummary.revision}（API ${baseSummary.apiVersion}）`
              : " · 无更早基线"}
          </p>
        </div>
        {olderRevisions.length > 0 && (
          <label className="text-[11px] text-[var(--console-muted)] flex items-center gap-1">
            比较基线
            <select
              className="rounded border border-[var(--console-line)] bg-white px-1.5 py-1 text-[11px] text-[var(--console-secondary)]"
              value={baseRevision ?? ""}
              onChange={(event) =>
                onBaseRevisionChange(Number(event.target.value))
              }
            >
              {olderRevisions.map((item) => (
                <option key={item.revision} value={item.revision}>
                  #{item.revision} · API {item.apiVersion}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="px-4 py-3 space-y-2 text-[11px]">
        {!selectedSummary ? (
          <p className="text-[var(--console-muted)]">修订摘要尚未加载。</p>
        ) : !baseSummary ? (
          <p className="text-[var(--console-muted)]">
            这是最早的修订，没有前序基线可比较。
          </p>
        ) : !diff ? (
          <p className="text-rose-700">摘要与详情不一致，差异已停止计算。</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-[var(--console-line)] bg-[var(--console-canvas)] px-2 py-1">
                API 版本{" "}
                <span className="font-mono">
                  {diff.apiVersion.from} → {diff.apiVersion.to}
                </span>
              </span>
              <span className="rounded border border-[var(--console-line)] bg-[var(--console-canvas)] px-2 py-1">
                OpenAPI{" "}
                <span className="font-mono">
                  {diff.openapiVersion.from} → {diff.openapiVersion.to}
                </span>
              </span>
              <span className="rounded border border-[var(--console-line)] bg-[var(--console-canvas)] px-2 py-1">
                验证 {validationLabel(diff.validationState.from)} →{" "}
                {validationLabel(diff.validationState.to)}
              </span>
              <span className="rounded border border-[var(--console-line)] bg-[var(--console-canvas)] px-2 py-1">
                大小 {formatDelta(diff.byteSizeDelta)} B
              </span>
            </div>
            <div className="rounded-lg border border-[var(--console-line)] bg-[var(--console-canvas)] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-[var(--console-muted)]">
                规模差异（基于存储摘要）
              </div>
              <div className="mt-1">
                <StatsDeltaLine stats={diff.stats} />
              </div>
            </div>
            <p className="text-[10px] text-[var(--console-muted)] leading-relaxed">
              差异只使用 RevisionSummary
              的存储统计与验证状态，不重新解析原始文档；
              因此与修订列表、概览计数一致。端点级/破坏性变更差异需要 P6-T004 的
              规范化 API 模型，本页不提供该结论。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function DiagnosticChip({
  severity,
}: {
  severity: "error" | "warning" | "suggestion";
}) {
  const labels = { error: "错误", warning: "告警", suggestion: "建议" };
  const styles = {
    error: "bg-rose-50 text-rose-700 border-rose-200",
    warning: "bg-amber-50 text-amber-700 border-amber-200",
    suggestion:
      "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  };
  return (
    <span
      className={`inline-flex rounded border px-1 py-0.5 text-[9px] font-medium ${styles[severity]}`}
    >
      {labels[severity]}
    </span>
  );
}
