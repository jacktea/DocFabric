import { useEffect, useRef, useState } from "react";
import {
  getProjectAnalytics,
  type AnalyticsFilters,
  type AnalyticsSiteReport,
  type ProjectAnalytics,
} from "../../services/analyticsService.ts";
import { Icon } from "../common/Icon.tsx";
import { ViewEmptyState, ViewSkeleton } from "../common/ListStates.tsx";
import { UiDatePicker } from "../common/DatePicker.tsx";
import { UiSelect } from "../common/Select.tsx";
import { AnalyticsTrend } from "./AnalyticsTrend.tsx";

const count = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  maximumFractionDigits: 1,
});
const rate = (value: number | null) =>
  value === null ? "不计算" : percent.format(value);
const kindLabels = { document: "文档", faq: "FAQ", api: "API 文档" };

function AnalyticsReport({ report }: { report: AnalyticsSiteReport }) {
  const t = report.totals;
  const cards = [
    {
      title: "页面浏览量（PV）",
      value: count.format(t.pageViews),
      note: "页面加载次数",
      icon: "visibility",
    },
    {
      title: "独立访客数（UV）",
      value: count.format(t.visitorDays),
      note: "访客日 · 每日去重后相加",
      icon: "person",
    },
    {
      title: "站内检索次数",
      value: count.format(t.searches),
      note: "读者站点检索",
      icon: "manage_search",
    },
    {
      title: "无结果率",
      value: rate(t.zeroResultRate),
      note: `${count.format(t.zeroResults)} 次无结果 / ${count.format(t.searches)} 次检索`,
      icon: "search_off",
    },
    {
      title: "有帮助率",
      value: rate(t.helpfulRate),
      note: `${count.format(t.helpfulVotes)} 票有帮助 / ${count.format(t.totalVotes)} 票`,
      icon: "thumb_up",
    },
  ];
  const noData =
    t.pageViews === 0 &&
    t.searches === 0 &&
    t.totalVotes === 0 &&
    report.failedQueries.length === 0;
  return (
    <>
      <p className="console-muted text-xs" role="status">
        {report.startDate} 至 {report.endDate}（UTC，含首尾）
      </p>
      <dl className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-5">
        {cards.map(({ title, value, note, icon }) => (
          <div key={title} className="console-panel min-w-0 p-4">
            <dt className="console-muted flex items-start justify-between gap-2 text-xs">
              <span>{title}</span>
              <Icon name={icon} size={16} />
            </dt>
            <dd className="mt-3 break-words text-2xl font-semibold tabular-nums">
              {value}
            </dd>
            <dd className="console-muted mt-1 text-xs">{note}</dd>
          </div>
        ))}
      </dl>
      {noData ? (
        <div className="console-panel">
          <ViewEmptyState
            icon="insights"
            title="这个时段暂无统计数据"
            hint="可切换站点或调整日期范围。"
          />
        </div>
      ) : (
        <>
          <AnalyticsTrend days={report.daily} />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <section
              className="console-panel min-w-0 p-4 sm:p-5"
              aria-labelledby="analytics-top-title"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="analytics-top-title" className="font-semibold">
                  热门访问内容
                </h2>
                <span className="console-muted text-xs">按 PV 取前 5 项</span>
              </div>
              <p className="console-muted mt-1 text-xs">
                仅列出当前发布版本可识别的内容。
              </p>
              {report.topContent.length === 0 ? (
                <p className="console-muted mt-5 text-sm">暂无可排名的内容</p>
              ) : (
                <table className="mt-3 w-full table-fixed text-left text-xs tabular-nums">
                  <thead className="console-muted">
                    <tr>
                      <th scope="col" className="w-3/5 pb-2">
                        内容
                      </th>
                      <th scope="col" className="pb-2 text-right">
                        PV
                      </th>
                      <th scope="col" className="pb-2 text-right">
                        有帮助率
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.topContent.map((item) => (
                      <tr
                        key={item.route}
                        className="border-t border-[var(--console-line)]"
                      >
                        <th
                          scope="row"
                          className="py-3 pr-2 text-left font-medium"
                        >
                          <span className="block break-words">
                            {item.title}
                          </span>
                          <span className="console-muted mt-1 block break-all font-normal">
                            {kindLabels[item.kind]} · {item.route}
                          </span>
                        </th>
                        <td className="text-right">
                          {count.format(item.pageViews)}
                        </td>
                        <td
                          className="text-right"
                          title={`${item.helpfulVotes} / ${item.totalVotes} 票`}
                        >
                          {rate(item.helpfulRate)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
            <section
              className="console-panel min-w-0 p-4 sm:p-5"
              aria-labelledby="analytics-failed-title"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="analytics-failed-title" className="font-semibold">
                  未命中检索
                </h2>
                <span className="console-muted text-xs">
                  按无结果次数取前 10 项
                </span>
              </div>
              <p className="console-muted mt-1 text-xs">
                词条来自所选日期内最近 90 天的明细。站点无结果总数为{" "}
                {count.format(t.zeroResults)} 次。
              </p>
              {report.failedQueries.length === 0 ? (
                <p className="console-muted mt-5 text-sm">
                  所选日期内暂无保留的未命中词条
                </p>
              ) : (
                <ul className="mt-3 divide-y divide-[var(--console-line)]">
                  {report.failedQueries.map((item) => (
                    <li
                      key={item.query}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-[var(--console-line)] py-3 first:border-t"
                    >
                      <span className="min-w-0 break-all text-sm font-medium">
                        {item.query}
                      </span>
                      <span className="console-muted shrink-0 text-xs tabular-nums">
                        {count.format(item.zeroResults)} /{" "}
                        {count.format(item.searches)} 次 ·{" "}
                        {rate(item.zeroResultRate)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}

type ReadState =
  | { kind: "loading" }
  | { kind: "ready"; data: ProjectAnalytics }
  | { kind: "error"; status?: number };

export function AnalyticsDashboardView({
  projectId,
  demo,
}: {
  projectId: string;
  demo: boolean;
}) {
  const [state, setState] = useState<ReadState>({ kind: "loading" });
  const [sites, setSites] = useState<ProjectAnalytics["sites"]>([]);
  const [draft, setDraft] = useState<AnalyticsFilters>({});
  const [applied, setApplied] = useState<AnalyticsFilters>({});
  const [attempt, setAttempt] = useState(0);
  const statusAnchor = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (demo) return;
    const request = new AbortController();
    void getProjectAnalytics(projectId, applied, request.signal).then(
      (data) => {
        if (request.signal.aborted) return;
        setSites(data.sites);
        setState({ kind: "ready", data });
        if (data.report) {
          const { siteId, startDate, endDate } = data.report;
          setDraft((current) =>
            current.siteId ? current : { siteId, startDate, endDate },
          );
        }
      },
      (err: { status?: number }) => {
        if (request.signal.aborted) return;
        if (err.status === 401 || err.status === 403 || err.status === 404)
          setSites([]);
        setState({ kind: "error", status: err.status });
      },
    );
    return () => request.abort();
  }, [projectId, demo, applied, attempt]);

  const unavailable =
    state.kind === "error" && [401, 403, 404].includes(state.status ?? 0);
  return (
    <div className="console-page console-palette min-w-0 flex-1 p-4 sm:p-6">
      <div className="mx-auto max-w-[1480px] space-y-4">
        <header>
          <h1
            ref={statusAnchor}
            tabIndex={-1}
            className="text-xl font-semibold sm:text-2xl"
          >
            访问分析
          </h1>
          <p className="console-muted mt-1 text-sm">
            发布站点的访问、读者检索与内容反馈
          </p>
        </header>
        {!demo && sites.length > 0 && (
          <form
            aria-label="分析筛选"
            className="console-panel flex flex-wrap items-end gap-3 p-4"
            onSubmit={(event) => {
              event.preventDefault();
              setState({ kind: "loading" });
              setApplied({ ...draft });
            }}
          >
            <div className="grid min-w-0 basis-full gap-1.5 sm:basis-auto sm:min-w-48 sm:max-w-60">
              <label
                htmlFor="analytics-site-select"
                className="console-muted text-xs"
              >
                目标站点
              </label>
              <UiSelect
                id="analytics-site-select"
                aria-label="目标站点"
                sizeVariant="md"
                value={draft.siteId ?? ""}
                onChange={(value) => setDraft({ ...draft, siteId: value })}
                placeholder="选择站点…"
                options={sites.map((site) => ({
                  value: site.siteId,
                  label: site.name,
                }))}
              />
            </div>
            <div className="grid min-w-0 gap-1.5 sm:min-w-40">
              <label
                htmlFor="analytics-start-date"
                className="console-muted text-xs"
              >
                开始日期（UTC）
              </label>
              <UiDatePicker
                id="analytics-start-date"
                aria-label="开始日期（UTC）"
                sizeVariant="md"
                required
                useUtcToday
                value={draft.startDate ?? ""}
                max={draft.endDate}
                onChange={(value) => setDraft({ ...draft, startDate: value })}
              />
            </div>
            <div className="grid min-w-0 gap-1.5 sm:min-w-40">
              <label
                htmlFor="analytics-end-date"
                className="console-muted text-xs"
              >
                结束日期（UTC）
              </label>
              <UiDatePicker
                id="analytics-end-date"
                aria-label="结束日期（UTC）"
                sizeVariant="md"
                required
                useUtcToday
                value={draft.endDate ?? ""}
                min={draft.startDate}
                onChange={(value) => setDraft({ ...draft, endDate: value })}
              />
            </div>
            <button
              className="console-button console-button-primary"
              type="submit"
            >
              应用筛选
            </button>
          </form>
        )}
        {demo ? (
          <div className="console-panel">
            <ViewEmptyState icon="insights" title="访问分析需要连接真实项目" />
          </div>
        ) : state.kind === "loading" ? (
          <div className="console-panel">
            <ViewSkeleton label="正在加载访问分析" variant="compact" />
          </div>
        ) : state.kind === "error" ? (
          <div className="console-panel space-y-3 p-5" role="alert">
            <p>
              {unavailable
                ? "没有权限访问此分析数据，或所选资源不可用。"
                : state.status === 400
                  ? "请选择最多 366 天的有效 UTC 日期范围。"
                  : "访问分析加载失败。"}
            </p>
            {!unavailable && state.status !== 400 && (
              <button
                type="button"
                className="console-button"
                onClick={() => {
                  statusAnchor.current?.focus();
                  setState({ kind: "loading" });
                  setAttempt((value) => value + 1);
                }}
              >
                重试加载
              </button>
            )}
          </div>
        ) : state.data.report ? (
          <AnalyticsReport report={state.data.report} />
        ) : (
          <div className="console-panel">
            <ViewEmptyState icon="insights" title="此项目还没有发布站点" />
          </div>
        )}
      </div>
    </div>
  );
}
