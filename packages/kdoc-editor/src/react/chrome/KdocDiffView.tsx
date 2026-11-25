// 通用两版 KDoc 内容对比视图。宿主负责决定比较哪两版（草稿 / 最近已批准
// 修订 / 任意历史 Revision），引擎只接收两侧块数据。
import type { JSONContent } from "@tiptap/core";
import {
  diffKdocBlocks,
  kdocBlockText,
  lineDiff,
  type KdocChangeKind,
} from "../../core/diff.ts";

const KIND_LABELS: Record<KdocChangeKind, string> = {
  added: "新增",
  removed: "删除",
  changed: "修改",
  moved: "顺序变化",
};

export interface KdocDiffViewProps {
  left: { label: string; blocks: readonly JSONContent[] };
  right: { label: string; blocks: readonly JSONContent[] };
  emptyCopy?: string;
}

export function KdocDiffView({
  left,
  right,
  emptyCopy = "两版内容相同。",
}: KdocDiffViewProps) {
  const changes = diffKdocBlocks(left.blocks, right.blocks);
  return (
    <div className="kdoc-diff">
      <p className="text-sm">
        {left.label} → {right.label} · {changes.length} 项变更
      </p>
      {changes.length === 0 && <p>{emptyCopy}</p>}
      <div
        className="comparison-changes"
        role="region"
        tabIndex={0}
        aria-label="块级差异明细"
      >
        {changes.map((change) => (
          <details
            key={`${change.kind}:${change.id}`}
            open
            className="comparison-change"
          >
            <summary>
              {KIND_LABELS[change.kind]} · {change.id}
            </summary>
            {(change.left || change.right) && (
              <div className="comparison-grid">
                <pre
                  aria-label={`${left.label} ${change.id}`}
                  className="comparison-code comparison-local"
                >
                  {kdocBlockText(change.left) || "（此版本无该块）"}
                </pre>
                <pre
                  aria-label={`${right.label} ${change.id}`}
                  className="comparison-code comparison-server"
                >
                  {kdocBlockText(change.right) || "（此版本无该块）"}
                </pre>
              </div>
            )}
            {change.kind === "changed" && change.left && change.right && (
              <details>
                <summary>查看行级差异（− 左 / + 右）</summary>
                <pre className="comparison-lines">
                  {lineDiff(
                    kdocBlockText(change.left),
                    kdocBlockText(change.right),
                  )?.map((line, index) => (
                    <span key={index} className={`diff-${line.kind}`}>
                      {line.kind === "local"
                        ? "+ "
                        : line.kind === "server"
                          ? "− "
                          : "  "}
                      {line.text}
                      {"\n"}
                    </span>
                  )) ?? "内容较长，请使用上方完整双栏核对。"}
                </pre>
              </details>
            )}
          </details>
        ))}
      </div>
    </div>
  );
}
