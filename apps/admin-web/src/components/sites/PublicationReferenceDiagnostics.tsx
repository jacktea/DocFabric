import { useEffect, useState } from "react";
import { buildBlockLink } from "@docfabric/kdoc-editor/core";
import type { PublicationReferenceProblem } from "../../services/siteService.ts";
import { CopyableId, formatTruncatedId } from "../patterns/index.ts";

const reasonLabels: Record<
  PublicationReferenceProblem["referenceDiagnostics"][number]["reason"],
  string
> = {
  target_unavailable: "目标文档不可用。请核对引用。",
  source_excluded: "目标文档未纳入本站内容来源。",
  version_excluded: "目标文档不适用于本站产品版本。",
  locale_hidden: "目标语言缺失，目标文档在此次发布中隐藏。",
  target_unapproved: "目标文档没有可供发布的已批准修订。",
  target_archived: "目标文档的空间或语言已归档。",
  anchor_missing: "目标章节在本次选中的已批准修订中不存在。",
  excerpt_outside_sources: "摘录目标不在本站内容来源，内容已冻结发布。",
  excerpt_scope_restricted:
    "摘录目标位于受限空间或自定义权限，未列入本站来源，摘录不可用。",
  excerpt_unavailable:
    "摘录目标不可用（缺少已批准修订、块缺失或当前账号不可读取）。",
  excerpt_binding_unsupported:
    "摘录目标块包含素材、片段或引用等绑定型内容，无法冻结为段落摘录。",
  excerpt_audience_risk:
    "公开站点摘录包含非 Public 受众内容，需要风险确认后才能激活。",
};

export function PublicationReferenceDiagnostics({
  projectId,
  report,
}: {
  projectId: string;
  report: PublicationReferenceProblem;
}) {
  const [expiredReport, setExpiredReport] =
    useState<PublicationReferenceProblem>();
  useEffect(() => {
    const expire = () => setExpiredReport(report);
    const timer = window.setTimeout(expire, 60_000);
    window.addEventListener("focus", expire);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", expire);
    };
  }, [report]);
  if (expiredReport === report)
    return <p role="status">引用诊断已过期。请重新解析以查看当前结果。</p>;

  return (
    <section aria-label="发布引用诊断" className="space-y-2 break-words">
      <p className="font-medium">文档引用阻止了本次发布</p>
      {report.referenceDiagnostics.length === 0 ? (
        <p>当前账号没有可查看的引用位置。</p>
      ) : (
        <ul className="space-y-2">
          {report.referenceDiagnostics.map((item) => {
            const documentLink = item.sourceKind === "document";
            const path = documentLink
              ? buildBlockLink({
                  projectId,
                  documentId: item.sourceId,
                  locale: item.actualLocale,
                  blockId: item.blockId,
                }) + `&mode=review&revision=${item.revision}&view=full`
              : `#/project/${encodeURIComponent(projectId)}/${item.sourceKind === "faq" ? "faq" : "snippets"}?${new URLSearchParams(
                  {
                    [item.sourceKind + "Id"]: item.sourceId,
                    locale: item.actualLocale,
                  },
                )}`;
            const sourceLabel =
              item.sourceTitle || formatTruncatedId(item.sourceId);
            const targetLabel =
              item.reason === "target_unavailable"
                ? "不可用或无权访问的目标"
                : item.targetTitle ||
                  (item.targetDocumentId
                    ? formatTruncatedId(item.targetDocumentId)
                    : null);
            return (
              <li
                className="min-w-0 space-y-1 rounded-lg border border-current/15 p-2"
                key={`${item.sourceKind}/${item.sourceId}/${item.revision}/${item.targetLocale}/${item.pointer}`}
              >
                <p className="font-medium">{reasonLabels[item.reason]}</p>
                <p className="text-xs opacity-90">
                  来源：{sourceLabel} · 修订 #{item.revision} ·{" "}
                  {item.actualLocale}
                  {item.actualLocale !== item.targetLocale &&
                    ` → ${item.targetLocale}`}
                </p>
                {targetLabel && (
                  <p className="text-xs opacity-85">目标：{targetLabel}</p>
                )}
                {item.blockExcerpt ? (
                  <p className="text-xs opacity-85">
                    所在块：「{item.blockExcerpt}」
                  </p>
                ) : (
                  item.reason !== "target_unavailable" && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs opacity-80">
                      <span>块位置：</span>
                      <CopyableId
                        value={item.blockId}
                        label="源引用块 ID"
                        truncate={{ head: 8, tail: 4 }}
                      />
                    </div>
                  )
                )}
                <a className="underline underline-offset-2" href={path}>
                  {documentLink ? "定位源引用" : "打开来源"}
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {report.diagnosticsTruncated && (
        <p>显示前 100 处可见引用。处理后重新解析可查看其余问题。</p>
      )}
    </section>
  );
}
