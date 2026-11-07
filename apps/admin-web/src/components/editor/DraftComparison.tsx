import { useMemo, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import type { EditorSession } from "../../editor/editorSession.ts";
import { EditorDialog, KdocDiffView } from "@docfabric/kdoc-editor/react";

/** KDoc 正文转编辑视图块数组；失败时返回 null，由调用方提示改用完整草稿核对。 */
function blocksOf(body: unknown): JSONContent[] | null {
  const converted = kdocToTiptap(body);
  if (!converted.ok) return null;
  return (converted.value.content ?? []) as JSONContent[];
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
  // 引擎差异视图只接收两侧块数据；比较哪两版由宿主决定（此处为本地输入
  // 与服务器最新 WorkingCopy，同一文档、同一语言、同一批准基准）。
  const localBlocks = useMemo(() => blocksOf(s.draft.body), [s.draft]);
  const serverBlocks = useMemo(
    () => (server ? blocksOf(server.body) : null),
    [server],
  );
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
            草稿差异概览（相对服务器）。保存不会生成 Revision。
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
          {localBlocks && serverBlocks ? (
            <KdocDiffView
              left={{ label: "当前草稿", blocks: localBlocks }}
              right={{ label: "服务器最新草稿", blocks: serverBlocks }}
              emptyCopy="本地内容与服务器草稿相同，可核对后保存以确认当前基准。"
            />
          ) : (
            <p role="alert" className="comparison-warning">
              正文结构无法转换为编辑视图，请复制本地完整草稿人工核对。
            </p>
          )}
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
