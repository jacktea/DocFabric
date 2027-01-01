import React, { useEffect, useMemo, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@jacktea/kdoc-editor/core";
import type { KDocDocument } from "@jacktea/kdoc-tiptap";
import {
  KdocDiffView,
  type KdocDiffMergeDecisions,
  type KdocThreeWayMergeDecisions,
} from "@jacktea/kdoc-diff";
import "@jacktea/kdoc-diff/styles.css";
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
import {
  analyzeConflictBodyMerge,
  buildMergedKdocBody,
  countUnresolvedBodyDecisions,
  evaluateMetadataFields,
  isKdocDocument,
  type ConflictMergeOutput,
  type ConflictMetadataChoice,
  type ConflictMetadataField,
} from "../../editor/conflictMerge.ts";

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
  /** Optional common-ancestor KDoc body to unlock 3-Way Merge. */
  baseBody?: unknown;
  /** Raw local KDoc document body for lossless merge output. */
  localBody?: unknown;
  /** Raw server KDoc document body for lossless merge output. */
  serverBody?: unknown;
  localSideLabel?: string;
  serverSideLabel?: string;
  baseSideLabel?: string;
  /** Optional metadata fields (e.g. title / question / audience) for inline 3-way/2-way merge. */
  metadataFields?: readonly ConflictMetadataField[];
  /** Informational reason shown when caller falls back to full-document overwrite mode. */
  mergeUnavailableReason?: string;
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
  onApplyMergedToEditor?: (output: ConflictMergeOutput) => void;
  onSaveMerged?: (output: ConflictMergeOutput) => void | Promise<void>;
}

/**
 * Shared 409/412 WorkingCopy conflict dialog for Document, FAQ, Snippet, and Import Overwrite.
 * Preserves local edits, enforces same-approved-revision basis checks, unlocks 3-Way Merge when a
 * common ancestor is present (or 2-Way block-level merge otherwise), and retains clipboard export
 * with manual textarea fallback.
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
  baseBody,
  localBody,
  serverBody,
  localSideLabel = "当前草稿",
  serverSideLabel = "服务器最新草稿",
  baseSideLabel = "共同基线",
  metadataFields,
  mergeUnavailableReason,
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
  onApplyMergedToEditor,
  onSaveMerged,
}) => {
  const [copyStatus, setCopyStatus] = useState("");
  const [copyFallback, setCopyFallback] = useState(false);
  const [threeWayDecisions, setThreeWayDecisions] =
    useState<KdocThreeWayMergeDecisions>({});
  const [twoWayDecisions, setTwoWayDecisions] =
    useState<KdocDiffMergeDecisions>({});
  const [metadataDecisions, setMetadataDecisions] = useState<
    Record<string, ConflictMetadataChoice>
  >({});
  const [mergeError, setMergeError] = useState("");

  useEffect(() => {
    setThreeWayDecisions({});
    setTwoWayDecisions({});
    setMetadataDecisions({});
    setMergeError("");
  }, [baseBody, localBody, serverBody, sameBasis, open]);

  const bodyAnalysis = useMemo(
    () =>
      hasServerData && sameBasis && onSaveMerged
        ? analyzeConflictBodyMerge({
            baseBody,
            localBody,
            serverBody,
            localLabel: localSideLabel,
            serverLabel: serverSideLabel,
            baseLabel: baseSideLabel,
          })
        : null,
    [
      hasServerData,
      sameBasis,
      onSaveMerged,
      baseBody,
      localBody,
      serverBody,
      localSideLabel,
      serverSideLabel,
      baseSideLabel,
    ],
  );

  const mergeEnabled = Boolean(
    hasServerData && sameBasis && onSaveMerged && bodyAnalysis !== null,
  );
  const isThreeWay = Boolean(
    mergeEnabled && bodyAnalysis?.mode === "three-way",
  );

  const metadataEval = useMemo(
    () =>
      evaluateMetadataFields(
        metadataFields ?? [],
        metadataDecisions,
        isThreeWay,
      ),
    [metadataFields, metadataDecisions, isThreeWay],
  );

  const bodyUnresolvedCount = bodyAnalysis
    ? countUnresolvedBodyDecisions(
        bodyAnalysis,
        threeWayDecisions,
        twoWayDecisions,
      )
    : 0;
  const bodyTotalConflicts = bodyAnalysis
    ? bodyAnalysis.mode === "three-way"
      ? bodyAnalysis.conflictAnchorIds.length
      : bodyAnalysis.changedAnchorIds.length
    : 0;
  const totalConflicts = bodyTotalConflicts + metadataEval.conflictCount;
  const totalUnresolved =
    bodyUnresolvedCount + metadataEval.unresolvedKeys.length;
  const totalAutoMerged =
    (bodyAnalysis?.autoMergedCount ?? 0) + metadataEval.autoMergedCount;

  const resolveMergeOutput = (): ConflictMergeOutput | null => {
    if (
      !mergeEnabled ||
      !bodyAnalysis ||
      !isKdocDocument(localBody) ||
      !isKdocDocument(serverBody)
    ) {
      return null;
    }
    if (totalUnresolved > 0) {
      setMergeError(`仍有 ${totalUnresolved} 处冲突或变更待选择。`);
      return null;
    }
    const mergedBody = buildMergedKdocBody({
      analysis: bodyAnalysis,
      baseBody,
      localBody,
      serverBody,
      threeWayDecisions,
      twoWayDecisions,
      localLabel: localSideLabel,
      serverLabel: serverSideLabel,
      baseLabel: baseSideLabel,
    });
    if (!mergedBody.ok) {
      setMergeError(mergedBody.error);
      return null;
    }
    setMergeError("");
    return {
      body: mergedBody.document,
      metadata: metadataEval.resolved,
    };
  };

  if (!open) return null;

  const primaryMergeLabel =
    totalUnresolved > 0
      ? isThreeWay
        ? `还有 ${totalUnresolved} 处冲突待解决`
        : `还有 ${totalUnresolved} 处变更待选择`
      : isThreeWay && totalConflicts === 0
        ? "一键保存合并结果"
        : "保存合并结果";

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
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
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
          </div>

          {sameBasis && (
            <div className="flex flex-wrap items-center gap-2">
              {mergeEnabled ? (
                <>
                  {onApplyMergedToEditor && (
                    <Button
                      type="button"
                      variant="secondary"
                      data-testid="conflict-apply-merged-btn"
                      disabled={busy || !canOverwrite || totalUnresolved > 0}
                      onClick={() => {
                        const output = resolveMergeOutput();
                        if (output) onApplyMergedToEditor(output);
                      }}
                    >
                      载入编辑器微调
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="default"
                    data-testid="conflict-save-merged-btn"
                    disabled={busy || !canOverwrite || totalUnresolved > 0}
                    onClick={() => {
                      const output = resolveMergeOutput();
                      if (output && onSaveMerged) void onSaveMerged(output);
                    }}
                  >
                    {primaryMergeLabel}
                  </Button>
                </>
              ) : (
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
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge
          tone="accent"
          className="comparison-basis max-w-full whitespace-normal break-all text-left"
        >
          {basisBadgeText}
        </StatusBadge>
        {mergeEnabled && (
          <div className="flex flex-wrap items-center gap-1.5">
            {isThreeWay ? (
              totalConflicts === 0 ? (
                <StatusBadge tone="success">
                  0 处冲突 · 已自动合并 {totalAutoMerged} 处
                </StatusBadge>
              ) : totalUnresolved > 0 ? (
                <StatusBadge tone="warning">
                  还有 {totalUnresolved} 处冲突待决策
                </StatusBadge>
              ) : (
                <StatusBadge tone="success">全部冲突已解决，可保存</StatusBadge>
              )
            ) : (
              <StatusBadge tone="info">
                两方逐块合并（无共同基线）
                {totalUnresolved > 0 ? ` · 待选择 ${totalUnresolved} 处` : ""}
              </StatusBadge>
            )}
          </div>
        )}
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

      {mergeError && (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription>{mergeError}</AlertDescription>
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
          {mergeUnavailableReason && !mergeEnabled && (
            <Alert role="status">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription>{mergeUnavailableReason}</AlertDescription>
            </Alert>
          )}

          {mergeEnabled && isThreeWay && totalConflicts === 0 && (
            <Alert variant="success" role="status">
              <ConsoleIcon name="check_circle" size={16} />
              <AlertDescription>
                可安全自动合并：双方修改位于不同段落或字段，已自动合并{" "}
                {totalAutoMerged} 处变更。核对后可一键保存（不生成 Revision）。
              </AlertDescription>
            </Alert>
          )}

          {mergeEnabled && metadataEval.hasVisibleChange && (
            <section
              className="overflow-hidden rounded-lg border border-border bg-card"
              aria-label="元数据合并"
              data-testid="conflict-metadata-merge"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5 text-xs font-semibold text-foreground">
                <span>元数据合并</span>
                <span className="font-normal text-muted-foreground">
                  {metadataEval.unresolvedKeys.length > 0
                    ? `${metadataEval.unresolvedKeys.length} 项待选择`
                    : "已全部就绪"}
                </span>
              </div>
              <div className="divide-y divide-border">
                {metadataEval.items.map((item) => {
                  if (item.status === "unchanged") return null;
                  const fmt =
                    item.field.formatValue ??
                    ((val: string) => val || "（空）");
                  const isConflict = item.status === "conflict";
                  const picked = item.resolvedChoice;
                  return (
                    <div
                      key={item.field.key}
                      className={`grid grid-cols-1 gap-2 px-3 py-2 text-xs md:grid-cols-[96px_1fr_auto] md:items-center ${
                        isConflict
                          ? picked
                            ? "bg-success-surface/50"
                            : "bg-warning-surface/60"
                          : "bg-success-surface/35"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold whitespace-nowrap text-foreground">
                        <span>{item.field.label}</span>
                        {isConflict && !picked && (
                          <StatusBadge tone="warning">冲突</StatusBadge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isConflict ? (
                          <>
                            <span
                              className={`rounded border px-1.5 py-0.5 ${
                                picked === "local"
                                  ? "border-info-border bg-info-surface font-medium text-info-surface-foreground"
                                  : picked
                                    ? "border-border text-muted-foreground line-through opacity-60"
                                    : "border-border bg-background text-foreground"
                              }`}
                            >
                              本地：{fmt(item.field.localValue)}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 ${
                                picked === "server"
                                  ? "border-success-border bg-success-surface font-medium text-success-surface-foreground"
                                  : picked
                                    ? "border-border text-muted-foreground line-through opacity-60"
                                    : "border-border bg-background text-foreground"
                              }`}
                            >
                              服务器：{fmt(item.field.serverValue)}
                            </span>
                            {isThreeWay &&
                              item.field.baseValue !== undefined && (
                                <span
                                  className={`rounded border px-1.5 py-0.5 ${
                                    picked === "base"
                                      ? "border-border bg-muted font-medium text-foreground"
                                      : picked
                                        ? "border-border text-muted-foreground line-through opacity-60"
                                        : "border-border bg-muted/40 text-muted-foreground"
                                  }`}
                                >
                                  基线：{fmt(item.field.baseValue)}
                                </span>
                              )}
                          </>
                        ) : (
                          <>
                            <span className="rounded border border-success-border bg-success-surface px-1.5 py-0.5 font-medium text-success-surface-foreground">
                              {item.status === "converged"
                                ? "双方一致"
                                : item.status === "auto-server"
                                  ? "采纳服务器"
                                  : "保留本地"}
                              ：{fmt(item.autoValue)}
                            </span>
                            {item.field.baseValue !== undefined && (
                              <span className="text-muted-foreground">
                                基线：{fmt(item.field.baseValue)}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {isConflict ? (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant={
                                picked === "local" ? "secondary" : "outline"
                              }
                              onClick={() => {
                                setMergeError("");
                                setMetadataDecisions((prev) => ({
                                  ...prev,
                                  [item.field.key]: "local",
                                }));
                              }}
                            >
                              采用本地
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant={
                                picked === "server" ? "secondary" : "outline"
                              }
                              onClick={() => {
                                setMergeError("");
                                setMetadataDecisions((prev) => ({
                                  ...prev,
                                  [item.field.key]: "server",
                                }));
                              }}
                            >
                              采用服务器
                            </Button>
                            {isThreeWay &&
                              item.field.baseValue !== undefined && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={
                                    picked === "base" ? "secondary" : "outline"
                                  }
                                  onClick={() => {
                                    setMergeError("");
                                    setMetadataDecisions((prev) => ({
                                      ...prev,
                                      [item.field.key]: "base",
                                    }));
                                  }}
                                >
                                  保留基线
                                </Button>
                              )}
                          </>
                        ) : (
                          <StatusBadge tone="success">已自动合并</StatusBadge>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {!mergeEnabled && (
            <p className="text-sm text-muted-foreground">
              草稿差异概览（相对服务器）。保存不会生成 Revision。
            </p>
          )}

          <div className="comparison-grid">
            <section className="comparison-card comparison-local">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="mb-0! text-sm font-semibold">
                  ● {localSideLabel}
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
                  ● {serverSideLabel}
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

          {mergeEnabled &&
          isKdocDocument(localBody) &&
          isKdocDocument(serverBody) ? (
            isThreeWay && isKdocDocument(baseBody) ? (
              <KdocDiffView
                left={{
                  label: localSideLabel,
                  format: "kdoc",
                  content: localBody as KDocDocument,
                }}
                right={{
                  label: serverSideLabel,
                  format: "kdoc",
                  content: serverBody as KDocDocument,
                }}
                base={{
                  label: baseSideLabel,
                  format: "kdoc",
                  content: baseBody as KDocDocument,
                }}
                threeWayDecisions={threeWayDecisions}
                onThreeWayDecisionChange={(next) => {
                  setMergeError("");
                  setThreeWayDecisions(next);
                }}
                defaultViewMode="split"
                previewHost={previewHost}
                emptyCopy={diffEmptyCopy}
              />
            ) : (
              <KdocDiffView
                left={{
                  label: localSideLabel,
                  format: "kdoc",
                  content: localBody as KDocDocument,
                }}
                right={{
                  label: serverSideLabel,
                  format: "kdoc",
                  content: serverBody as KDocDocument,
                }}
                mode="merge"
                decisions={twoWayDecisions}
                onDecisionChange={(next) => {
                  setMergeError("");
                  setTwoWayDecisions(next);
                }}
                defaultViewMode="split"
                previewHost={previewHost}
                emptyCopy={diffEmptyCopy}
              />
            )
          ) : localBlocks && serverBlocks ? (
            <KdocDiffView
              left={{ label: localSideLabel, blocks: localBlocks }}
              right={{ label: serverSideLabel, blocks: serverBlocks }}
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
