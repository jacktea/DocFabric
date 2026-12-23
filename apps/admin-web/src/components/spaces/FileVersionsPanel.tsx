import React, { useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  ConsoleIcon,
  toast,
} from "@docfabric/ui";
import { ConfirmAction, StatusBadge } from "../patterns/index.ts";
import type { CoreDocumentFileVersion } from "../../services/coreApiTypes.ts";
import {
  buildFileContentUrl,
  formatFileSize,
  resolveFileIconName,
  shortSha256,
} from "./fileDocumentModel.ts";

export interface FileVersionsPanelProps {
  documentId: string;
  versions: CoreDocumentFileVersion[];
  loading: boolean;
  error: string | null;
  canRestore: boolean;
  isArchived: boolean;
  restoringVersion: number | null;
  onRetry: () => void;
  onRestoreVersion: (version: number) => Promise<void>;
  onOpenNewVersion?: () => void;
  /** Render flat without an outer Card frame or duplicate title (e.g. inside a Sheet drawer). */
  embedded?: boolean;
}

export const FileVersionsPanel: React.FC<FileVersionsPanelProps> = ({
  documentId,
  versions,
  loading,
  error,
  canRestore,
  isArchived,
  restoringVersion,
  onRetry,
  onRestoreVersion,
  onOpenNewVersion,
  embedded = false,
}) => {
  const [confirmTarget, setConfirmTarget] =
    useState<CoreDocumentFileVersion | null>(null);

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      toast.success("已复制校验指纹");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };

  const body = (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {!embedded && (
            <>
              <ConsoleIcon
                name="history"
                size={16}
                className="text-muted-foreground"
              />
              <h3 className="text-sm font-semibold text-foreground">
                不可变版本历史
              </h3>
            </>
          )}
          <StatusBadge tone="neutral" variant="outline">
            {versions.length} 个版本
          </StatusBadge>
        </div>
        {onOpenNewVersion && canRestore && !isArchived && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="file-upload-new-version-btn"
            onClick={onOpenNewVersion}
          >
            <ConsoleIcon name="file_upload" size={14} />
            <span>上传新版本</span>
          </Button>
        )}
      </div>

      {loading ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          正在加载版本历史…
        </p>
      ) : error ? (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={15} />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button type="button" variant="outline" size="xs" onClick={onRetry}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : versions.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          暂无版本记录
        </p>
      ) : (
        <ul className="divide-y divide-border" data-testid="file-versions-list">
          {versions.map((item) => {
            const downloadHref = buildFileContentUrl(documentId, {
              version: item.version,
              download: true,
            });
            const isRestoringThis = restoringVersion === item.version;
            return (
              <li
                key={item.version}
                data-testid={`file-version-row-${item.version}`}
                className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ConsoleIcon
                      name={resolveFileIconName(item.extension)}
                      size={14}
                      className="text-muted-foreground"
                    />
                    <span className="text-sm font-semibold tabular-nums text-foreground">
                      v{item.version}
                    </span>
                    <span className="break-all text-sm text-foreground">
                      {item.originalFilename}
                    </span>
                    {item.isCurrent && (
                      <StatusBadge tone="info">当前最新</StatusBadge>
                    )}
                    {item.isInReview && (
                      <StatusBadge tone="warning">待审中</StatusBadge>
                    )}
                    {item.isApproved && (
                      <StatusBadge tone="success">已批准</StatusBadge>
                    )}
                    {item.restoredFromVersion && (
                      <StatusBadge tone="neutral" variant="outline">
                        恢复自 v{item.restoredFromVersion}
                      </StatusBadge>
                    )}
                    {item.previewDowngraded && (
                      <StatusBadge tone="warning" variant="outline">
                        仅下载
                      </StatusBadge>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{formatFileSize(item.byteSize)}</span>
                    <span>{item.extension || "无扩展名"}</span>
                    <span>
                      上传人：
                      {item.createdByDisplayName ??
                        (item.createdByUserId ? "已移除成员" : "系统")}
                    </span>
                    <span>{new Date(item.createdAt).toLocaleString()}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto px-1 py-0 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                      title={`点击复制完整 SHA-256：${item.sha256}`}
                      onClick={() => void handleCopySha(item.sha256)}
                    >
                      <span>{shortSha256(item.sha256)}</span>
                      <ConsoleIcon name="content_copy" size={11} />
                    </Button>
                  </div>

                  {item.note && (
                    <p className="text-xs leading-relaxed text-foreground/90">
                      {item.note}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button asChild type="button" variant="outline" size="xs">
                    <a href={downloadHref} download={item.originalFilename}>
                      <ConsoleIcon name="download" size={13} />
                      <span>下载</span>
                    </a>
                  </Button>
                  {canRestore && !isArchived && !item.isCurrent && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={restoringVersion !== null}
                      data-testid={`file-restore-version-${item.version}`}
                      onClick={() => setConfirmTarget(item)}
                    >
                      <ConsoleIcon
                        name={isRestoringThis ? "sync" : "restore"}
                        size={13}
                        className={isRestoringThis ? "animate-spin" : undefined}
                      />
                      <span>
                        {isRestoringThis ? "正在恢复…" : "恢复为最新版"}
                      </span>
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-3 text-[11px] text-muted-foreground">
        历史版本为不可变留痕记录，不支持直接删除单条中间版本；如需下线请使用「归档」或将整个文件移入回收站。
      </p>

      <ConfirmAction
        open={confirmTarget !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmTarget(null);
        }}
        title={
          confirmTarget
            ? `将 v${confirmTarget.version} 恢复为最新版？`
            : "恢复历史版本"
        }
        description={
          confirmTarget
            ? `系统将追加生成新的不可变版本号并引用 v${confirmTarget.version}（${confirmTarget.originalFilename}）的内容。既有历史记录与已批准版本指针均保持不变，且不会自动触发审核。`
            : ""
        }
        confirmLabel="确认恢复为最新版"
        confirmVariant="default"
        onConfirm={async () => {
          if (!confirmTarget) return;
          const version = confirmTarget.version;
          setConfirmTarget(null);
          await onRestoreVersion(version);
        }}
      />
    </>
  );

  if (embedded) {
    return <div data-testid="file-versions-panel">{body}</div>;
  }

  return (
    <Card className="p-5" data-testid="file-versions-panel">
      {body}
    </Card>
  );
};
