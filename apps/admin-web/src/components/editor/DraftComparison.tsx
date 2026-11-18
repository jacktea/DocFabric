import { useMemo, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { KdocDiffView } from "@docfabric/kdoc-editor/react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Textarea,
} from "@docfabric/ui";
import type { EditorSession } from "../../editor/editorSession.ts";
import { ModalDialog, StatusBadge } from "../patterns/index.ts";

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
    <ModalDialog
      label="当前草稿已更新，本地输入已保留"
      onClose={onClose}
      panelClassName="console-palette w-[min(1040px,94vw)] max-h-[90vh] bg-card text-card-foreground rounded-xl shadow-2xl border border-border flex flex-col overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">
            当前草稿已更新，本地输入已保留
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            自动保存已暂停。仅比较同一文档、同一语言、同一批准基准的本地输入与服务器最新
            WorkingCopy。
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭对话框"
          onClick={onClose}
        >
          <ConsoleIcon name="close" size={16} />
        </Button>
      </div>

      <div className="p-5 space-y-4 overflow-y-auto overflow-x-hidden min-h-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            tone="accent"
            className="comparison-basis whitespace-normal text-left"
          >
            同一文档 · 语言 {s.snapshot.draft.value.locale} · 本地批准基准：
            {s.draft.expectedApprovedRevision ?? "无"} · 服务器批准基准：
            {server ? (server.approvedRevision ?? "无") : "待读取"}
          </StatusBadge>
        </div>

        {status && (
          <Alert role="status">
            <ConsoleIcon name="info" size={16} />
            <AlertDescription>{status}</AlertDescription>
          </Alert>
        )}

        {server && !s.comparable && (
          <Alert variant="warning" role="alert" className="comparison-warning">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription>
              批准基准已变化，禁止同基准差异比较或自动合并。请复制本地输入后人工核对；未更换保存基准。
            </AlertDescription>
          </Alert>
        )}

        {server && s.comparable && (
          <>
            <p className="text-sm text-muted-foreground">
              草稿差异概览（相对服务器）。保存不会生成 Revision。
            </p>
            <div className="comparison-grid">
              <section className="comparison-card comparison-local">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="mb-0! text-sm font-semibold">
                    ● 本地未保存修改
                  </h3>
                  <StatusBadge tone="accent">当前编辑</StatusBadge>
                </div>
                <p className="text-sm font-medium break-words">
                  {s.draft.title}
                </p>
                <p className="mt-1 text-xs break-words">
                  {s.cacheWarning || "本地输入保留在当前编辑器"}
                </p>
              </section>
              <section className="comparison-card comparison-server">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="mb-0! text-sm font-semibold">
                    ● 服务器端最新草稿
                  </h3>
                  <StatusBadge tone="success">已持久化</StatusBadge>
                </div>
                <p className="text-sm font-medium break-words">
                  {server.title}
                </p>
                <p className="mt-1 text-xs break-all">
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
              <Alert
                variant="warning"
                role="alert"
                className="comparison-warning"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription>
                  正文结构无法转换为编辑视图，请复制本地完整草稿人工核对。
                </AlertDescription>
              </Alert>
            )}
          </>
        )}

        <Alert variant="warning" role="status" className="comparison-warning">
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>
            {s.cacheWarning ||
              "本地缓存按当前账号及文档隔离保留。重新加载前需确认丢弃本地输入。"}
          </AlertDescription>
        </Alert>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
            disabled={s.savingDraft || s.busy || s.pendingOperation}
            onClick={onDiscard}
          >
            重新加载服务器草稿
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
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
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            返回编辑器（保留本地内容）
          </Button>
          {s.comparable && (
            <Button
              type="button"
              variant="default"
              size="sm"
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
            </Button>
          )}
        </div>

        {copy && (
          <p role="status" className="text-xs text-muted-foreground">
            {copy}
          </p>
        )}

        {fallback && (
          <Textarea
            aria-label="手动复制完整本地草稿"
            readOnly
            value={localJSON}
            onFocus={(e) => e.currentTarget.select()}
            className="h-36 font-mono text-xs"
          />
        )}
      </div>
    </ModalDialog>
  );
}
