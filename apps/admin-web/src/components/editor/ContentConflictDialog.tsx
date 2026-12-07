import React, { useState } from "react";
import type { JSONContent } from "@tiptap/core";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-diff";
import "@docfabric/kdoc-diff/styles.css";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Textarea,
} from "@docfabric/ui";
import {
  AsyncState,
  copyTextToClipboard,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";

export interface ContentConflictCardInfo {
  title?: string | null;
  subtitle: React.ReactNode;
  badge?: string;
}

export interface ContentConflictDialogProps {
  open?: boolean;
  title?: string;
  description?: string;
  basisBadgeText: React.ReactNode;
  statusMessage?: string;
  loading?: boolean;
  loadingLabel?: string;
  loadError?: string;
  sameBasis: boolean;
  hasServerData: boolean;
  localCard: ContentConflictCardInfo;
  serverCard: ContentConflictCardInfo;
  localBlocks: JSONContent[] | null;
  serverBlocks: JSONContent[] | null;
  diffEmptyCopy?: string;
  unconvertibleCopy?: string;
  warningNote?: string;
  localCopyPayload: string;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  busy?: boolean;
  canOverwrite?: boolean;
  onClose: () => void;
  onReloadServer: () => void;
  onOverwriteServer: () => void;
}

/**
 * Shared 409/412 WorkingCopy conflict comparison dialog for Document, FAQ, and Snippet.
 * Preserves local edits, enforces same-approved-revision basis checks, renders split KdocDiffView,
 * and provides clipboard export with manual textarea fallback.
 */
export const ContentConflictDialog: React.FC<ContentConflictDialogProps> = ({
  open = true,
  title = "当前草稿已更新，本地输入已保留",
  description = "自动保存已暂停。仅比较同一实体、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。",
  basisBadgeText,
  statusMessage,
  loading = false,
  loadingLabel = "正在读取服务器最新草稿…",
  loadError,
  sameBasis,
  hasServerData,
  localCard,
  serverCard,
  localBlocks,
  serverBlocks,
  diffEmptyCopy = "本地内容与服务器草稿相同，可核对后保存以确认当前基准。",
  unconvertibleCopy = "正文结构无法转换为编辑视图，请复制本地完整草稿人工核对。",
  warningNote = "本地缓存按当前账号及内容隔离保留。重新加载服务器草稿会丢弃本地未保存修改，需再次确认；保存工作副本不会生成 Revision。",
  localCopyPayload,
  previewHost,
  busy = false,
  canOverwrite = true,
  onClose,
  onReloadServer,
  onOverwriteServer,
}) => {
  const [copyStatus, setCopyStatus] = useState("");
  const [copyFallback, setCopyFallback] = useState(false);

  if (!open) return null;

  return (
    <ModalDialog
      label="当前草稿已更新，本地输入已保留"
      title={title}
      titleAction={
        description ? (
          <HelpTip label="查看冲突说明" side="bottom" content={description} />
        ) : undefined
      }
      layout="panel"
      size="4xl"
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
            disabled={busy}
            onClick={onReloadServer}
          >
            重新加载服务器草稿
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              const copied = await copyTextToClipboard(localCopyPayload);
              if (copied) {
                setCopyStatus("本地完整草稿已复制");
              } else {
                setCopyFallback(true);
                setCopyStatus("复制不可用，请选择下方完整草稿手动复制");
              }
            }}
          >
            复制本地内容
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            返回编辑器（保留本地内容）
          </Button>
          {sameBasis && (
            <Button
              type="button"
              variant="default"
              disabled={busy || !canOverwrite}
              onClick={onOverwriteServer}
            >
              已核对，用本地内容替换服务器草稿
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge
          tone="accent"
          className="comparison-basis whitespace-normal text-left"
        >
          {basisBadgeText}
        </StatusBadge>
      </div>

      {statusMessage && (
        <Alert role="status">
          <ConsoleIcon name="info" size={16} />
          <AlertDescription>{statusMessage}</AlertDescription>
        </Alert>
      )}

      {loading && (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel={loadingLabel}
        />
      )}

      {loadError && (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {hasServerData && !sameBasis && (
        <Alert variant="warning" role="alert" className="comparison-warning">
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>
            批准基准已变化，禁止同基准差异比较或自动合并。请复制本地输入后人工核对；未更换保存基准。
          </AlertDescription>
        </Alert>
      )}

      {hasServerData && sameBasis && (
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
                <StatusBadge tone="accent">
                  {localCard.badge ?? "当前编辑"}
                </StatusBadge>
              </div>
              {localCard.title && (
                <p className="text-sm font-medium break-words">
                  {localCard.title}
                </p>
              )}
              <p className="mt-1 text-xs break-words">{localCard.subtitle}</p>
            </section>
            <section className="comparison-card comparison-server">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="mb-0! text-sm font-semibold">
                  ● 服务器端最新草稿
                </h3>
                <StatusBadge tone="success">
                  {serverCard.badge ?? "已持久化"}
                </StatusBadge>
              </div>
              {serverCard.title && (
                <p className="text-sm font-medium break-words">
                  {serverCard.title}
                </p>
              )}
              <p className="mt-1 text-xs break-all">{serverCard.subtitle}</p>
            </section>
          </div>
          {localBlocks && serverBlocks ? (
            <KdocDiffView
              left={{ label: "当前草稿", blocks: localBlocks }}
              right={{ label: "服务器最新草稿", blocks: serverBlocks }}
              defaultViewMode="split"
              previewHost={previewHost}
              emptyCopy={diffEmptyCopy}
            />
          ) : (
            <Alert
              variant="warning"
              role="alert"
              className="comparison-warning"
            >
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription>{unconvertibleCopy}</AlertDescription>
            </Alert>
          )}
        </>
      )}

      <Alert variant="warning" role="status" className="comparison-warning">
        <ConsoleIcon name="warning" size={16} />
        <AlertDescription>{warningNote}</AlertDescription>
      </Alert>

      {copyStatus && (
        <p role="status" className="text-xs text-muted-foreground">
          {copyStatus}
        </p>
      )}

      {copyFallback && (
        <Textarea
          aria-label="手动复制完整本地草稿"
          readOnly
          value={localCopyPayload}
          onFocus={(e) => e.currentTarget.select()}
          className="h-36 font-mono text-xs"
        />
      )}
    </ModalDialog>
  );
};
