import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@docfabric/ui";
import { useEffect, useRef } from "react";
import type { AnalyticsSiteReport } from "../../services/analyticsService.ts";

type Day = AnalyticsSiteReport["daily"][number];

const series = [
  { key: "pageViews", label: "PV（次/日）", color: "#4743b8", dash: [] },
  {
    key: "uniqueVisitors",
    label: "UV（访客/日）",
    color: "#006da0",
    dash: [6, 3],
  },
  { key: "searches", label: "检索（次/日）", color: "#007561", dash: [2, 3] },
] as const;

function paint(canvas: HTMLCanvasElement, days: Day[]) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (width <= 0 || height <= 0) return;
  const density = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  context.scale(density, density);

  const rawMax = Math.max(
    1,
    ...days.flatMap((day) => series.map(({ key }) => day[key])),
  );
  const step = Math.max(1, Math.ceil(rawMax / 4));
  const max = step * 4;
  const left = 14 + Math.max(24, String(max).length * 7);
  const right = width - 18;
  const top = 16;
  const bottom = height - 26;
  const x = (index: number) =>
    days.length === 1
      ? (left + right) / 2
      : left + ((right - left) * index) / (days.length - 1);
  const y = (value: number) => bottom - (value / max) * (bottom - top);

  const styles = getComputedStyle(canvas);
  const ink = styles.getPropertyValue("--console-ink").trim() || "#25334c";
  const line = styles.getPropertyValue("--console-line").trim() || "#d4d9e1";
  context.font = `11px ${styles.fontFamily}`;
  for (let value = 0; value <= max; value += step) {
    context.strokeStyle = line;
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillStyle = ink;
    context.textAlign = "right";
    context.fillText(String(value), left - 8, y(value) + 4);
  }
  const tickCount = width >= 500 ? 5 : 3;
  const ticks = new Set(
    Array.from({ length: tickCount }, (_, index) =>
      Math.round(((days.length - 1) * index) / (tickCount - 1)),
    ),
  );
  context.textAlign = "center";
  for (const index of ticks) {
    context.fillText(days[index].date.slice(5), x(index), height - 6);
  }
  for (const { key, color, dash } of series) {
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 2;
    context.setLineDash([...dash]);
    context.beginPath();
    days.forEach((day, index) => {
      if (index === 0) context.moveTo(x(index), y(day[key]));
      else context.lineTo(x(index), y(day[key]));
    });
    context.stroke();
    if (days.length === 1) {
      context.beginPath();
      context.arc(x(0), y(days[0][key]), 3, 0, Math.PI * 2);
      context.fill();
    }
  }
}

export function AnalyticsTrend({ days }: { days: Day[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const draw = () => paint(node, days);
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    return () => observer.disconnect();
  }, [days]);

  return (
    <section
      className="console-panel space-y-3 p-4 sm:p-5"
      aria-labelledby="analytics-trend-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="analytics-trend-title" className="font-semibold">
          访问与检索趋势
        </h2>
        <ul
          className="flex flex-wrap gap-x-4 gap-y-1 text-xs"
          aria-label="图例"
        >
          {series.map(({ key, label, color }) => (
            <li key={key} className="flex items-center gap-1.5">
              <span
                className="w-4 border-t-2"
                style={{
                  borderColor: color,
                  borderStyle:
                    key === "pageViews"
                      ? "solid"
                      : key === "uniqueVisitors"
                        ? "dashed"
                        : "dotted",
                }}
                aria-hidden="true"
              />
              {label}
            </li>
          ))}
        </ul>
      </div>
      <canvas
        ref={canvas}
        className="block h-52 w-full sm:h-64"
        aria-hidden="true"
      />
      <details className="text-xs">
        <summary className="w-fit cursor-pointer rounded py-1.5 focus-visible:outline focus-visible:outline-2">
          查看每日数据（UTC）
        </summary>
        <Table className="mt-2 w-full text-left tabular-nums">
          <TableHeader className="text-muted-foreground">
            <TableRow>
              <TableHead scope="col">日期（UTC）</TableHead>
              <TableHead scope="col">PV（次）</TableHead>
              <TableHead scope="col">UV（访客）</TableHead>
              <TableHead scope="col">检索（次）</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {days.map((day) => (
              <TableRow key={day.date} className="border-t border-border">
                <TableHead className="py-1.5 pr-1 font-normal" scope="row">
                  {day.date}
                </TableHead>
                <TableCell>{day.pageViews}</TableCell>
                <TableCell>{day.uniqueVisitors}</TableCell>
                <TableCell>{day.searches}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </section>
  );
}
