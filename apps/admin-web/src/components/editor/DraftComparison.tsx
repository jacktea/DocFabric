import { useMemo } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@jacktea/kdoc-tiptap";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@jacktea/kdoc-editor/core";
import type { EditorSession } from "../../editor/editorSession.ts";
import type { SaveDraft } from "../../services/editorService.ts";
import {
  formatAudienceLabel,
  type ConflictMergeOutput,
  type ConflictMetadataField,
} from "../../editor/conflictMerge.ts";
import { ContentConflictDialog } from "./ContentConflictDialog.tsx";

/** KDoc 正文转编辑视图块数组；失败时返回 null，由调用方提示改用完整草稿核对。 */
function blocksOf(body: unknown): JSONContent[] | null {
  const converted = kdocToTiptap(body);
  if (!converted.ok) return null;
  return (converted.value.content ?? []) as JSONContent[];
}

export interface MergedDocumentDraft {
  title: string;
  audience: SaveDraft["audience"];
  body: SaveDraft["body"];
}

export function DraftComparison({
  session: s,
  status,
  previewHost,
  onClose,
  onDiscard,
  onSave,
  onApplyMerged,
  onSaveMerged,
}: {
  session: EditorSession;
  status: string;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  onClose: () => void;
  onDiscard: () => void;
  onSave: () => void;
  onApplyMerged?: (merged: MergedDocumentDraft) => void;
  onSaveMerged?: (merged: MergedDocumentDraft) => Promise<void> | void;
}) {
  const server = s.comparison?.draft.value;
  // 本地缓存恢复场景（restore）未持久化原始起点，自动降级为两方逐块合并；
  // 正常在线编辑冲突以打开/上次保存时的 snapshot.draft.value 作为三方共同基线。
  const baseDraft = s.hasRestoredLocalCache ? null : s.snapshot.draft.value;

  const localBlocks = useMemo(() => blocksOf(s.draft.body), [s.draft]);
  const serverBlocks = useMemo(
    () => (server ? blocksOf(server.body) : null),
    [server],
  );
  const metadataFields = useMemo<ConflictMetadataField[]>(() => {
    if (!server) return [];
    return [
      {
        key: "title",
        label: "文档标题",
        baseValue: baseDraft?.title,
        localValue: s.draft.title,
        serverValue: server.title,
      },
      {
        key: "audience",
        label: "可见范围",
        baseValue: baseDraft?.audience,
        localValue: s.draft.audience,
        serverValue: server.audience,
        formatValue: formatAudienceLabel,
      },
    ];
  }, [baseDraft, s.draft.title, s.draft.audience, server]);

  const toMergedDraft = (output: ConflictMergeOutput): MergedDocumentDraft => ({
    title: output.metadata.title ?? s.draft.title,
    audience:
      (output.metadata.audience as SaveDraft["audience"]) ?? s.draft.audience,
    body: output.body as SaveDraft["body"],
  });

  const localJSON = JSON.stringify(s.draft, null, 2);

  return (
    <ContentConflictDialog
      title={
        baseDraft
          ? "解决草稿保存冲突（三方合并）"
          : "当前草稿已更新，本地输入已保留"
      }
      description="自动保存已暂停。仅比较同一文档、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。"
      basisBadgeText={
        <>
          同一文档 · 语言 {s.snapshot.draft.value.locale} · 本地批准基准：
          {s.draft.expectedApprovedRevision ?? "无"} · 服务器批准基准：
          {server ? (server.approvedRevision ?? "无") : "待读取"}
          {baseDraft
            ? ` · 共同基线：${baseDraft.workingCopyVersion}`
            : " · 无共同基线（逐块合并）"}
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
      baseBody={baseDraft?.body ?? null}
      localBody={s.draft.body}
      serverBody={server?.body ?? null}
      metadataFields={metadataFields}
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
        "本地缓存按当前账号及文档隔离保留。重新加载前需确认丢弃本地输入；保存合并结果不会生成 Revision。"
      }
      onClose={onClose}
      onReloadServer={onDiscard}
      onOverwriteServer={onSave}
      onApplyMergedToEditor={
        onApplyMerged
          ? (output) => onApplyMerged(toMergedDraft(output))
          : undefined
      }
      onSaveMerged={
        onSaveMerged
          ? (output) => onSaveMerged(toMergedDraft(output))
          : undefined
      }
    />
  );
}
