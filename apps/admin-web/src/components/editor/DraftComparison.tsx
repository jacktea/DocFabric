import { useState } from "react";
import type { EditorSession } from "../../editor/editorSession.ts";
import { compareDrafts, lineDiff } from "../../editor/draftRecovery.ts";
import { EditorDialog } from "./EditorDialog.tsx";

function preview(value: string) {
  try {
    const node: unknown = JSON.parse(value);
    const text = (n: unknown): string => {
      if (typeof n === "string") return n;
      if (!n || typeof n !== "object") return "";
      const b = n as {
        text?: string;
        type?: string;
        content?: unknown[];
        attrs?: Record<string, unknown>;
      };
      if (typeof b.text === "string") return b.text;
      if (b.content)
        return b.content
          .map(text)
          .join(
            b.type === "codeBlock" ||
              b.type === "paragraph" ||
              b.type === "heading"
              ? ""
              : "\n",
          );
      if (b.attrs) return JSON.stringify(b.attrs, null, 2);
      return JSON.stringify(n, null, 2);
    };
    return text(node);
  } catch {
    return value;
  }
}

export function DraftComparison({
  session: s,
  status,
  onClose,
  onDiscard,
  onSave,
}: {
  session: EditorSession;
  status: string;
  onClose: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const [copy, setCopy] = useState("");
  const [fallback, setFallback] = useState(false);
  const server = s.comparison?.draft.value;
  const changes =
    server && s.comparable
      ? compareDrafts(s.draft, {
          ...server,
          expectedApprovedRevision: server.approvedRevision,
        })
      : [];
  const localJSON = JSON.stringify(s.draft, null, 2);
  return (
    <EditorDialog wide title="当前草稿已更新，本地输入已保留" onClose={onClose}>
      <p>
        自动保存已暂停。仅比较同一文档、同一语言、同一批准基准的本地输入与服务器最新
        WorkingCopy。
      </p>
      <p className="comparison-basis">
        本地批准基准：{s.draft.expectedApprovedRevision ?? "无"} ·
        服务器批准基准：{server ? (server.approvedRevision ?? "无") : "待读取"}
      </p>
      {status && <p role="status">{status}</p>}
      {server && !s.comparable && (
        <p role="alert" className="comparison-warning">
          批准基准已变化，禁止同基准差异比较或自动合并。请复制本地输入后人工核对；未更换保存基准。
        </p>
      )}
      {server && s.comparable && (
        <>
          <p className="text-sm">
            草稿差异概览 · {changes.length} 项变更（相对服务器）。保存不会生成
            Revision。
          </p>
          <div className="comparison-grid">
            <section className="comparison-card comparison-local">
              <h3>● 本地未保存修改</h3>
              <p className="text-sm">{s.draft.title}</p>
              <p className="text-xs">
                {s.cacheWarning || "本地输入保留在当前编辑器"}
              </p>
            </section>
            <section className="comparison-card comparison-server">
              <h3>● 服务器端最新草稿</h3>
              <p className="text-sm">{server.title}</p>
              <p className="text-xs">
                已持久化 WorkingCopy · {server.workingCopyVersion}
              </p>
            </section>
          </div>
          <div className="comparison-changes">
            {changes.map((c) => (
              <details key={c.id} open className="comparison-change">
                <summary>
                  {
                    {
                      added: "新增",
                      removed: "删除",
                      changed: "修改",
                      moved: "顺序变化",
                    }[c.kind]
                  }{" "}
                  · {c.id}
                </summary>
                <div className="comparison-grid">
                  <pre
                    aria-label={`本地 ${c.id}`}
                    className="comparison-code comparison-local"
                  >
                    {preview(c.local) || "（本地已删除）"}
                  </pre>
                  <pre
                    aria-label={`服务器 ${c.id}`}
                    className="comparison-code comparison-server"
                  >
                    {preview(c.server) || "（服务器无此块）"}
                  </pre>
                </div>
                {c.local !== c.server &&
                  preview(c.local) === preview(c.server) && (
                    <p className="text-xs">
                      正文相同，格式或引用属性有变化，请展开行级差异核对。
                    </p>
                  )}
                <details>
                  <summary>查看行级差异（+ 本地 / − 服务器）</summary>
                  <pre className="comparison-lines">
                    {lineDiff(c.local, c.server)?.map((line, i) => (
                      <span key={i} className={`diff-${line.kind}`}>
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
              </details>
            ))}
            {changes.length === 0 && (
              <p>本地内容与服务器草稿相同，可核对后保存以确认当前基准。</p>
            )}
          </div>
        </>
      )}
      <p className="comparison-warning">
        {s.cacheWarning ||
          "本地缓存按当前账号及文档隔离保留。重新加载前需确认丢弃本地输入。"}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className="editor-action"
          disabled={s.savingDraft || s.busy || s.pendingOperation}
          onClick={onDiscard}
        >
          重新加载服务器草稿
        </button>
        <button
          className="editor-action"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(localJSON);
              setCopy("本地完整草稿已复制");
            } catch {
              setFallback(true);
              setCopy("复制不可用，请选择下方完整草稿手动复制");
            }
          }}
        >
          复制本地内容
        </button>
        <button className="editor-action" onClick={onClose}>
          返回编辑器（保留本地内容）
        </button>
        {s.comparable && (
          <button
            className="editor-primary"
            disabled={
              !s.writable ||
              s.offline ||
              s.savingDraft ||
              s.busy ||
              s.pendingOperation
            }
            onClick={onSave}
          >
            已核对，用本地内容替换服务器草稿
          </button>
        )}
      </div>
      <p role="status">{copy}</p>
      {fallback && (
        <textarea
          aria-label="手动复制完整本地草稿"
          readOnly
          value={localJSON}
          onFocus={(e) => e.currentTarget.select()}
          className="editor-input h-36"
        />
      )}
    </EditorDialog>
  );
}
