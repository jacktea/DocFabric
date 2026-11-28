import { useMemo } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import type { EditorSession } from "../../editor/editorSession.ts";
import { ContentConflictDialog } from "./ContentConflictDialog.tsx";

/** KDoc 正文转编辑视图块数组；失败时返回 null，由调用方提示改用完整草稿核对。 */
function blocksOf(body: unknown): JSONContent[] | null {
  const converted = kdocToTiptap(body);
  if (!converted.ok) return null;
  return (converted.value.content ?? []) as JSONContent[];
}

export function DraftComparison({
  session: s,
  status,
  previewHost,
  onClose,
  onDiscard,
  onSave,
}: {
  session: EditorSession;
  status: string;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  onClose: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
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
    <ContentConflictDialog
      title="当前草稿已更新，本地输入已保留"
      description="自动保存已暂停。仅比较同一文档、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。"
      basisBadgeText={
        <>
          同一文档 · 语言 {s.snapshot.draft.value.locale} · 本地批准基准：
          {s.draft.expectedApprovedRevision ?? "无"} · 服务器批准基准：
          {server ? (server.approvedRevision ?? "无") : "待读取"}
        </>
      }
      statusMessage={status}
      sameBasis={Boolean(server && s.comparable)}
      hasServerData={Boolean(server)}
      localCard={{
        title: s.draft.title,
        subtitle: s.cacheWarning || "本地输入保留在当前编辑器",
        badge: "当前编辑",
      }}
      serverCard={{
        title: server?.title,
        subtitle: server
          ? `已持久化 WorkingCopy · ${server.workingCopyVersion}`
          : "",
        badge: "已持久化",
      }}
      localBlocks={localBlocks}
      serverBlocks={serverBlocks}
      localCopyPayload={localJSON}
      previewHost={previewHost}
      busy={s.savingDraft || s.busy || s.pendingOperation}
      canOverwrite={
        s.writable &&
        !s.offline &&
        !s.savingDraft &&
        !s.busy &&
        !s.pendingOperation
      }
      warningNote={
        s.cacheWarning ||
        "本地缓存按当前账号及文档隔离保留。重新加载前需确认丢弃本地输入。"
      }
      onClose={onClose}
      onReloadServer={onDiscard}
      onOverwriteServer={onSave}
    />
  );
}
