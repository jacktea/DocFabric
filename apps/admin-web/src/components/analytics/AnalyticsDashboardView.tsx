import {
  Card,
  ConsoleIcon as Icon,
  DatePicker,
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
  Button,
} from "@docfabric/ui";
import {
  FilterToolbar,
  PageShell,
  PageHeader,
  Section,
} from "../patterns/index.ts";
import { useEffect, useRef, useState } from "react";
import {
  getProjectAnalytics,
  type AnalyticsFilters,
  type AnalyticsSiteReport,
  type ProjectAnalytics,
} from "../../services/analyticsService.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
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
      <p className="text-muted-foreground text-xs" role="status">
        {report.startDate} 至 {report.endDate}（UTC，含首尾）
      </p>
      <dl className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-5">
        {cards.map(({ title, value, note, icon }) => (
          <Card
            key={title}
            className="gap-0 rounded-lg py-0 shadow-none min-w-0 p-3.5"
          >
            <dt className="text-muted-foreground flex items-start justify-between gap-2 text-xs">
              <span>{title}</span>
              <Icon name={icon} size={16} />
            </dt>
            <dd className="mt-2 break-words text-2xl font-semibold tabular-nums">
              {value}
            </dd>
            <dd className="text-muted-foreground mt-0.5 text-xs">{note}</dd>
          </Card>
        ))}
      </dl>
      {noData ? (
        <Card className="gap-0 py-0 shadow-xs">
          <AsyncState
            state="empty"
            icon="insights"
            title="这个时段暂无统计数据"
            description="可切换站点或调整日期范围。"
          />
        </Card>
      ) : (
        <>
          <AnalyticsTrend days={report.daily} />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Section
              id="analytics-top-title"
              title="热门访问内容"
              description="仅列出当前发布版本可识别的内容。"
              actions={
                <span className="text-muted-foreground text-xs">
                  按 PV 取前 5 项
                </span>
              }
            >
              {report.topContent.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  暂无可排名的内容
                </p>
              ) : (
                <Table className="w-full table-fixed text-left text-xs tabular-nums">
                  <TableHeader className="text-muted-foreground">
                    <TableRow>
                      <TableHead scope="col" className="w-3/5 pb-2">
                        内容
                      </TableHead>
                      <TableHead scope="col" className="pb-2 text-right">
                        PV
                      </TableHead>
                      <TableHead scope="col" className="pb-2 text-right">
                        有帮助率
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.topContent.map((item) => (
                      <TableRow
                        key={item.route}
                        className="border-t border-border"
                      >
                        <TableHead
                          scope="row"
                          className="py-3 pr-2 text-left font-medium"
                        >
                          <span className="block break-words">
                            {item.title}
                          </span>
                          <span className="text-muted-foreground mt-1 block break-all font-normal">
                            {kindLabels[item.kind]} · {item.route}
                          </span>
                        </TableHead>
                        <TableCell className="text-right">
                          {count.format(item.pageViews)}
                        </TableCell>
                        <TableCell
                          className="text-right"
                          title={`${item.helpfulVotes} / ${item.totalVotes} 票`}
                        >
                          {rate(item.helpfulRate)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Section>
            <Section
              id="analytics-failed-title"
              title="未命中检索"
              description={`词条来自所选日期内最近 90 天的明细。站点无结果总数为 ${count.format(t.zeroResults)} 次。`}
              actions={
                <span className="text-muted-foreground text-xs">
                  按无结果次数取前 10 项
                </span>
              }
            >
              {report.failedQueries.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  所选日期内暂无保留的未命中词条
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {report.failedQueries.map((item) => (
                    <li
                      key={item.query}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-border py-3 first:border-t"
                    >
                      <span className="min-w-0 break-all text-sm font-medium">
                        {item.query}
                      </span>
                      <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                        {count.format(item.zeroResults)} /{" "}
                        {count.format(item.searches)} 次 ·{" "}
                        {rate(item.zeroResultRate)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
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
    <PageShell>
      <PageHeader
        title="访问分析"
        description="发布站点的访问、读者检索与内容反馈"
        headingRef={statusAnchor}
      />
      {!demo && sites.length > 0 && (
        <form
          aria-label="分析筛选"
          onSubmit={(event) => {
            event.preventDefault();
            setState({ kind: "loading" });
            setApplied({ ...draft });
          }}
        >
          <FilterToolbar
            filters={[
              {
                id: "analytics-site-select",
                label: "目标站点",
                value: draft.siteId ?? "",
                onChange: (value) => setDraft({ ...draft, siteId: value }),
                placeholder: "选择站点…",
                className: "min-w-44",
                options: sites.map((site) => ({
                  value: site.siteId,
                  label: site.name,
                })),
              },
            ]}
            extraFilters={
              <>
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="analytics-start-date"
                    className="text-xs text-muted-foreground whitespace-nowrap"
                  >
                    开始日期（UTC）
                  </label>
                  <DatePicker
                    id="analytics-start-date"
                    aria-label={`开始日期（UTC） ${draft.startDate || "选择日期"}`}
                    required
                    useUtcToday
                    value={draft.startDate ?? ""}
                    max={draft.endDate}
                    onChange={(value) =>
                      setDraft({ ...draft, startDate: value })
                    }
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="analytics-end-date"
                    className="text-xs text-muted-foreground whitespace-nowrap"
                  >
                    结束日期（UTC）
                  </label>
                  <DatePicker
                    id="analytics-end-date"
                    aria-label={`结束日期（UTC） ${draft.endDate || "选择日期"}`}
                    required
                    useUtcToday
                    value={draft.endDate ?? ""}
                    min={draft.startDate}
                    onChange={(value) => setDraft({ ...draft, endDate: value })}
                  />
                </div>
                <Button
                  size="sm"
                  type="submit"
                  disabled={state.kind === "loading"}
                >
                  应用筛选
                </Button>
              </>
            }
          />
        </form>
      )}
      {demo ? (
        <Card className="gap-0 py-0 shadow-xs">
          <AsyncState
            state="empty"
            icon="insights"
            title="访问分析需要连接真实项目"
          />
        </Card>
      ) : state.kind === "loading" ? (
        <Card className="gap-0 py-0 shadow-xs">
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载访问分析"
          />
        </Card>
      ) : state.kind === "error" ? (
        <Card className="gap-0 py-0 shadow-xs space-y-3 p-5" role="alert">
          <p>
            {unavailable
              ? "没有权限访问此分析数据，或所选资源不可用。"
              : state.status === 400
                ? "请选择最多 366 天的有效 UTC 日期范围。"
                : "访问分析加载失败。"}
          </p>
          {!unavailable && state.status !== 400 && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => {
                statusAnchor.current?.focus();
                setState({ kind: "loading" });
                setAttempt((value) => value + 1);
              }}
            >
              重试加载
            </Button>
          )}
        </Card>
      ) : state.data.report ? (
        <AnalyticsReport report={state.data.report} />
      ) : (
        <Card className="gap-0 py-0 shadow-xs">
          <AsyncState
            state="empty"
            icon="insights"
            title="此项目还没有发布站点"
          />
        </Card>
      )}
    </PageShell>
  );
}
