import React from "react";
import { Section } from "../patterns/index.ts";
import type { DocumentSummaryCounts } from "../../types.ts";

interface DocumentSummaryStripProps {
  summary: DocumentSummaryCounts;
}

export const DocumentSummaryStrip: React.FC<DocumentSummaryStripProps> = ({
  summary,
}) => {
  const entries = [
    { key: "total", label: "全部文档", value: summary.total },
    { key: "draft", label: "草稿", value: summary.draft },
    { key: "in-review", label: "审核中", value: summary.inReview },
    { key: "approved", label: "已批准", value: summary.approved },
    { key: "archived", label: "已归档", value: summary.archived },
  ];

  return (
    <Section
      ariaLabel="文档编校统计"
      contentClassName="flex flex-wrap items-center justify-between gap-3"
    >
      <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
        {entries.map(({ key, label, value }) => (
          <div
            key={key}
            className="flex items-baseline gap-2 whitespace-nowrap"
          >
            <dt className="console-muted text-xs">{label}</dt>
            <dd
              className={`tabular-nums text-[var(--console-ink)] ${key === "total" ? "text-base font-semibold" : "text-[13px]"}`}
              data-testid={`summary-${key}`}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="console-muted text-xs">
        文档状态反映编校阶段；发布状态由发布站点独立管理
      </p>
    </Section>
  );
};
