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
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { AsyncState, Section } from "../patterns/index.ts";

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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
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
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definition.apiDefinitionId, refreshToken, retryToken]);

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
      <Section
        title="契约修订历史"
        description={`共 ${definition.revisionCount} 次导入`}
        contentClassName="px-0 py-0"
        actions={
          writable ? (
            <Button type="button" size="sm" onClick={onImportRequested}>
              + 导入新修订
            </Button>
          ) : undefined
        }
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-[11px]">
          <Button
            type="button"
            size="xs"
            variant={onlyValid ? "outline" : "secondary"}
            aria-pressed={!onlyValid}
            onClick={() => setOnlyValid(false)}
          >
            全部状态
          </Button>
          <Button
            type="button"
            size="xs"
            variant={onlyValid ? "secondary" : "outline"}
            aria-pressed={onlyValid}
            onClick={() => setOnlyValid(true)}
          >
            仅有效
          </Button>
        </div>

        {loading ? (
          <AsyncState state="loading" loadingLabel="正在加载修订…" />
        ) : loadError ? (
          <div role="alert" className="p-4 text-[11px] text-destructive">
            修订加载失败：{loadError}
            <Button
              type="button"
              variant="link"
              size="xs"
              className="ml-2 h-auto p-0 underline"
              onClick={() => setRetryToken((token) => token + 1)}
            >
              重试
            </Button>
          </div>
        ) : visibleRevisions.length === 0 ? (
          <div className="px-6 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              {onlyValid ? "没有有效修订。" : "尚无修订。"}
            </p>
            {writable && !onlyValid && (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="mt-2 h-auto p-0 text-[11px] font-medium"
                onClick={onImportRequested}
              >
                导入首个修订
              </Button>
            )}
          </div>
        ) : (
          <ul
            tabIndex={0}
            aria-label="契约修订列表"
            className="max-h-[520px] divide-y divide-border overflow-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          >
            {visibleRevisions.map((item) => {
              const selected = item.revision === selectedRevision;
              return (
                <li key={item.revision}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    className={`w-full px-4 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-muted/60 ${
                      selected ? "bg-accent" : ""
                    }`}
                    onClick={() => setSelectedRevision(item.revision)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        #{item.revision}
                      </span>
                      <ValidationChip state={item.validationState} />
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                      API {item.apiVersion} · OpenAPI {item.openapiVersion}
                    </div>
                    <div className="mt-0.5 text-[10px] text-muted-foreground">
                      <StatsLine stats={item.stats} />
                    </div>
                    <div className="mt-0.5 text-[10px] text-muted-foreground">
                      {formatDateTime(item.createdAt)} · {item.importedBy}
                    </div>
                    {item.validationState === "invalid" && (
                      <div className="mt-1 text-[10px] text-destructive">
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
          <div className="border-t border-border px-4 py-2 text-center">
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 text-[11px] underline"
              disabled={loadingMore}
              onClick={() => {
                if (nextCursor) void load(nextCursor, true);
              }}
            >
              {loadingMore ? "正在加载…" : "加载更多修订"}
            </Button>
          </div>
        )}
      </Section>

      <section className="min-w-0 space-y-3">
        {selectedRevision === null ? (
          <EmptyRevisionDetail
            writable={writable}
            onImportRequested={onImportRequested}
          />
        ) : detailLoading ? (
          <Section ariaLabel="正在加载修订详情">
            <AsyncState state="loading" loadingLabel="正在加载修订详情…" />
          </Section>
        ) : detailError ? (
          <div
            role="alert"
            className="rounded-xl border border-destructive-border bg-destructive-surface p-4 text-xs text-destructive-surface-foreground"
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
            <details className="rounded-xl border border-border bg-surface">
              <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-secondary-foreground">
                查看原始文档（{formatBytes(detail.byteSize)}）
              </summary>
              <pre
                tabIndex={0}
                aria-label="原始 OpenAPI 文档"
                className="max-h-[420px] overflow-auto border-t border-border bg-muted/40 p-4 text-[11px] leading-relaxed text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
              >
                {detail.document}
              </pre>
            </details>
          </>
        ) : null}
        {writable && (
          <p className="text-[10px] text-muted-foreground">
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
    <Section ariaLabel="尚无修订">
      <div className="py-6 text-center">
        <p className="text-sm font-medium text-secondary-foreground">
          尚无修订
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          导入 OpenAPI 文档后，这里会显示不可变修订、验证结果与差异。
        </p>
        {writable && (
          <Button
            type="button"
            size="sm"
            className="mt-3"
            onClick={onImportRequested}
          >
            导入首个修订
          </Button>
        )}
      </div>
    </Section>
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
    <Section
      title={`修订 #${detail.revision} 详情`}
      description={`API ${detail.apiVersion} · OpenAPI ${detail.openapiVersion} · ${detail.sourceFormat.toUpperCase()}`}
      actions={
        <ValidationChip
          state={detail.validation.state}
          validation={detail.validation}
        />
      }
    >
      <div className="grid gap-2 text-[11px] sm:grid-cols-3">
        <div>
          <div className="text-muted-foreground">接口规模</div>
          <div className="mt-0.5">
            <StatsLine stats={detail.stats} />
          </div>
        </div>
        <div>
          <div className="text-muted-foreground">文档大小</div>
          <div className="mt-0.5">{formatBytes(detail.byteSize)}</div>
        </div>
        <div>
          <div className="text-muted-foreground">导入</div>
          <div className="mt-0.5">
            {formatDateTime(detail.createdAt)} · {detail.importedBy}
          </div>
        </div>
      </div>
      {summaryMatches === false && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-[11px] text-destructive-surface-foreground"
        >
          修订摘要与精确详情不一致，已停止差异计算。请重新加载或报告契约问题。
        </div>
      )}
      <div className="pt-3">
        <div className="mb-1 text-[10px] tracking-wide uppercase text-muted-foreground">
          本修订验证结果
        </div>
        {detail.validation.diagnostics.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">无诊断信息。</p>
        ) : (
          <div
            tabIndex={0}
            aria-label="修订诊断列表"
            className="max-h-[260px] overflow-y-auto overflow-x-hidden rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          >
            <table className="w-full text-[11px]">
              <thead className="bg-muted/60 text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">级别</th>
                  <th className="px-2 py-1.5 text-left font-medium">位置</th>
                  <th className="px-2 py-1.5 text-left font-medium">消息</th>
                  <th className="px-2 py-1.5 text-left font-medium">阻塞</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {detail.validation.diagnostics.map((diagnostic, index) => (
                  <tr key={`${diagnostic.path}-${index}`}>
                    <td className="px-2 py-1.5">
                      <DiagnosticChip severity={diagnostic.severity} />
                    </td>
                    <td className="px-2 py-1.5 font-mono text-muted-foreground">
                      {diagnostic.path}
                      {diagnostic.line
                        ? ` · ${diagnostic.line}:${diagnostic.column ?? 1}`
                        : ""}
                    </td>
                    <td className="px-2 py-1.5 text-secondary-foreground">
                      {diagnostic.message}
                    </td>
                    <td className="px-2 py-1.5 text-muted-foreground">
                      {diagnostic.blocking ? "是" : "否"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-1 text-[10px] text-muted-foreground">
          共 {totalDiagnostics(detail.validation)} 条诊断；状态为 “
          {validationLabel(detail.validation.state)}”。
        </p>
      </div>
    </Section>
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
    <Section
      title="契约差异比对"
      description={
        selectedSummary
          ? `修订 #${selectedSummary.revision}（API ${selectedSummary.apiVersion}）${
              baseSummary
                ? ` 相对 修订 #${baseSummary.revision}（API ${baseSummary.apiVersion}）`
                : " · 无更早基线"
            }`
          : "修订详情"
      }
      actions={
        olderRevisions.length > 0 ? (
          <label
            htmlFor="api-revision-base-select"
            className="flex items-center gap-1 text-[11px] text-muted-foreground"
          >
            比较基线
            <Select
              value={baseRevision !== null ? String(baseRevision) : ""}
              onValueChange={(next) => onBaseRevisionChange(Number(next))}
            >
              <SelectTrigger
                id="api-revision-base-select"
                size="sm"
                aria-label="比较基线修订"
                className="min-w-[170px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {olderRevisions.map((item) => (
                  <SelectItem key={item.revision} value={String(item.revision)}>
                    #{item.revision} · API {item.apiVersion}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        ) : undefined
      }
    >
      <div className="space-y-2 text-[11px]">
        {!selectedSummary ? (
          <p className="text-muted-foreground">修订摘要尚未加载。</p>
        ) : !baseSummary ? (
          <p className="text-muted-foreground">
            这是最早的修订，没有前序基线可比较。
          </p>
        ) : !diff ? (
          <p className="text-destructive">摘要与详情不一致，差异已停止计算。</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                API 版本{" "}
                <span className="font-mono">
                  {diff.apiVersion.from} → {diff.apiVersion.to}
                </span>
              </span>
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                OpenAPI{" "}
                <span className="font-mono">
                  {diff.openapiVersion.from} → {diff.openapiVersion.to}
                </span>
              </span>
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                验证 {validationLabel(diff.validationState.from)} →{" "}
                {validationLabel(diff.validationState.to)}
              </span>
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                大小 {formatDelta(diff.byteSizeDelta)} B
              </span>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
              <div className="text-[10px] tracking-wide uppercase text-muted-foreground">
                规模差异（基于存储摘要）
              </div>
              <div className="mt-1">
                <StatsDeltaLine stats={diff.stats} />
              </div>
            </div>
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              差异只使用 RevisionSummary
              的存储统计与验证状态，不重新解析原始文档；
              因此与修订列表、概览计数一致。端点级/破坏性变更差异需要 P6-T004 的
              规范化 API 模型，本页不提供该结论。
            </p>
          </>
        )}
      </div>
    </Section>
  );
}

function DiagnosticChip({
  severity,
}: {
  severity: "error" | "warning" | "suggestion";
}) {
  const labels = { error: "错误", warning: "告警", suggestion: "建议" };
  const styles = {
    error:
      "border-destructive-border bg-destructive-surface text-destructive-surface-foreground",
    warning:
      "border-warning-border bg-warning-surface text-warning-surface-foreground",
    suggestion: "border-primary/30 bg-accent text-primary",
  };
  return (
    <span
      className={`inline-flex rounded border px-1 py-0.5 text-[9px] font-medium ${styles[severity]}`}
    >
      {labels[severity]}
    </span>
  );
}
