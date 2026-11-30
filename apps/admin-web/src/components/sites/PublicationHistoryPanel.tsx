import { randomId } from "../../utils/randomId.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PublicationHistory,
  PublicationRollback,
  RollbackComparison,
  Site,
  SiteService,
} from "../../services/siteService.ts";
import {
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  Textarea,
} from "@docfabric/ui";
import {
  CopyableId,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { activationChanges } from "./siteActivation.ts";
import { rollbackDocumentChanges } from "./siteRollback.ts";
import { OpenLiveSiteButton } from "./OpenLiveSiteButton.tsx";
import {
  formatBuildPrefix,
  formatSnapshotPrefix,
  summaryRows,
} from "./sitePublications.ts";
const reasons: Record<string, string> = {
  current: "当前激活制品",
  no_current: "尚无当前激活制品",
  not_succeeded: "构建未成功，无可回滚制品",
  artifact_unavailable: "当前或目标制品缺失或损坏",
};
/** History is independent of the mutable draft and the selected build panel. */
export function PublicationHistoryPanel({
  siteId,
  client,
  disabled,
  liveSite,
  onOpenEntrypoints,
  onCurrentBuildChange,
  onChanged,
}: {
  siteId: string;
  client: SiteService;
  disabled: boolean;
  /** Current Site read model for the rollback success open-live action. */
  liveSite?: Site;
  onOpenEntrypoints?: () => void;
  onCurrentBuildChange?: (buildId: string | null) => void;
  onChanged: () => void;
}) {
  const [history, setHistory] = useState<PublicationHistory | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<string | null>(null),
    [comparison, setComparison] = useState<RollbackComparison | null>(null),
    [comparing, setComparing] = useState(false),
    [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState(false),
    [deleteBuildTarget, setDeleteBuildTarget] = useState<
      PublicationHistory["items"][number] | null
    >(null),
    [deleteRollbackTarget, setDeleteRollbackTarget] = useState<{
      buildNo?: number | null;
      rollback: PublicationRollback;
    } | null>(null),
    [confirm, setConfirm] = useState(false),
    [policy, setPolicy] = useState(false),
    [reason, setReason] = useState(""),
    [success, setSuccess] = useState(false);
  const generation = useRef(0),
    alive = useRef(true),
    key = useRef<string | null>(null),
    pendingBody = useRef<{
      token: string;
      policy: boolean;
      reason: string;
    } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  const load = useCallback(
    async (cursor?: string) => {
      const n = ++generation.current;
      setLoading(true);
      setError(null);
      setComparison(null);
      setConfirm(false);
      key.current = null;
      pendingBody.current = null;
      try {
        const r = await client.history(siteId, cursor);
        if (alive.current && n === generation.current) {
          setHistory(r.value);
          onCurrentBuildChange?.(r.value.currentBuildId ?? null);
        }
      } catch (e) {
        if (alive.current && n === generation.current) {
          setHistory(null);
          onCurrentBuildChange?.(null);
          setError(e instanceof Error ? e.message : "历史加载失败");
        }
      } finally {
        if (alive.current && n === generation.current) setLoading(false);
      }
    },
    [siteId, client, onCurrentBuildChange],
  );
  useEffect(() => {
    setHistory(null);
    setBusy(false);
    setComparing(false);
    setSuccess(false);
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  const compare = async (build: string) => {
    const n = ++generation.current;
    setComparing(true);
    setComparison(null);
    setError(null);
    setSuccess(false);
    setPolicy(false);
    setReason("");
    key.current = null;
    pendingBody.current = null;
    try {
      const r = await client.rollbackComparison(siteId, build);
      if (alive.current && n === generation.current) setComparison(r.value);
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(e instanceof Error ? e.message : "回滚比较失败");
    } finally {
      if (alive.current && n === generation.current) setComparing(false);
    }
  };
  const rollback = async () => {
    if (!comparison) return;
    const n = ++generation.current;
    setBusy(true);
    setError(null);
    key.current ??= `rollback-${randomId()}`;
    pendingBody.current ??= {
      token: comparison.comparisonToken,
      policy,
      reason,
    };
    const body = pendingBody.current;
    try {
      await client.rollback(
        siteId,
        comparison.targetBuild.buildId,
        body.token,
        body.policy,
        body.reason,
        key.current,
      );
      if (!alive.current || n !== generation.current) return;
      setConfirm(false);
      setSuccess(true);
      setBusy(false);
      await load();
      if (alive.current && generation.current === n + 1) onChanged();
    } catch (e) {
      if (!alive.current || n !== generation.current) return;
      setConfirm(false);
      setError(e instanceof Error ? e.message : "回滚失败");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500) {
        setComparison(null);
        key.current = null;
        pendingBody.current = null;
      }
    } finally {
      if (alive.current && n === generation.current) setBusy(false);
    }
  };
  const documentChanges = comparison
    ? rollbackDocumentChanges(comparison.current, comparison.target)
    : [];
  const removeHistoryBuild = async () => {
    if (!deleteBuildTarget) return;
    setDeleting(true);
    setError(null);
    setSuccess(false);
    try {
      await client.deleteBuild(siteId, deleteBuildTarget.build.buildId);
      if (!alive.current) return;
      setDeleteBuildTarget(null);
      await load();
      if (alive.current) onChanged();
    } catch (e) {
      if (alive.current) {
        setDeleteBuildTarget(null);
        setError(e instanceof Error ? e.message : "发布历史删除失败");
      }
    } finally {
      if (alive.current) setDeleting(false);
    }
  };
  const removeRollback = async () => {
    if (!deleteRollbackTarget) return;
    setDeleting(true);
    setError(null);
    setSuccess(false);
    try {
      await client.deleteRollback(
        siteId,
        deleteRollbackTarget.rollback.rollbackId,
      );
      if (!alive.current) return;
      setDeleteRollbackTarget(null);
      await load();
    } catch (e) {
      if (alive.current) {
        setDeleteRollbackTarget(null);
        setError(e instanceof Error ? e.message : "回滚记录删除失败");
      }
    } finally {
      if (alive.current) setDeleting(false);
    }
  };
  return (
    <Section
      ariaLabel="发布历史与回滚"
      title="发布历史与回滚"
      description="复用保留的完整历史制品，切换当前激活的发布版本；草稿、编校状态与历史记录保持独立。"
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || busy || comparing}
          onClick={() => void load()}
        >
          <ConsoleIcon name="refresh" size={14} />
          刷新发布历史
        </Button>
      }
    >
      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          正在加载发布历史…
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface p-3 text-sm text-destructive-surface-foreground"
        >
          {error}。请重新加载比较，核对当前激活制品。
        </p>
      ) : null}
      {success ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-success-border bg-success-surface p-3 text-sm text-success-surface-foreground"
        >
          <ConsoleIcon name="check_circle" size={16} className="shrink-0" />
          <span className="min-w-0 flex-1">
            回滚成功，已复用历史制品并追加切换记录。
          </span>
          {liveSite ? (
            <OpenLiveSiteButton
              site={liveSite}
              compact
              size="xs"
              testId="rollback-live"
              onOpenEntrypoints={onOpenEntrypoints}
            />
          ) : null}
        </div>
      ) : null}
      {!loading && history
        ? (() => {
            const orderedHistoryItems = [...history.items].sort((a, b) => {
              const bNo = b.build.buildNo ?? null;
              const aNo = a.build.buildNo ?? null;
              if (bNo !== null && aNo !== null && bNo !== aNo) {
                return bNo - aNo;
              }
              return b.build.createdAt.localeCompare(a.build.createdAt);
            });
            const currentItem =
              orderedHistoryItems.find((item) => item.isCurrent) ?? null;
            return (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                  <span>当前激活：</span>
                  {history.currentPublicationId ? (
                    <>
                      <span className="font-medium text-foreground">
                        {formatSnapshotPrefix(
                          history.currentSnapshotNo ??
                            currentItem?.snapshot.snapshotNo,
                        )}
                      </span>
                      {history.currentBuildId ? (
                        <span className="font-medium text-foreground">
                          {formatBuildPrefix(
                            history.currentBuildNo ??
                              currentItem?.build.buildNo,
                          )}
                        </span>
                      ) : null}
                      {currentItem ? (
                        <span>
                          · 构建于{" "}
                          {new Date(currentItem.build.createdAt).toLocaleString(
                            "zh-CN",
                          )}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span>尚无当前激活制品</span>
                  )}
                </div>
                {!history.items.length ? (
                  <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
                    尚无构建发布历史。
                  </p>
                ) : (
                  <div
                    role="region"
                    aria-label="发布历史列表"
                    tabIndex={0}
                    className="max-h-96 space-y-2 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
                  >
                    {orderedHistoryItems.map((item) => {
                      const buildTime = new Date(
                        item.build.createdAt,
                      ).toLocaleString("zh-CN");
                      const snapshotTime = new Date(
                        item.snapshot.createdAt,
                      ).toLocaleString("zh-CN");
                      const statusLabel = item.isCurrent
                        ? "当前激活"
                        : item.build.state === "succeeded"
                          ? "历史成功候选"
                          : "构建未成功";
                      return (
                        <article
                          key={item.build.buildId}
                          data-build-id={item.build.buildId}
                          aria-label={`历史制品 ${buildTime} ${statusLabel}`}
                          className={`min-w-0 space-y-2 rounded-xl border p-3 ${
                            item.isCurrent
                              ? "border-success-border bg-success-surface/40"
                              : "border-border"
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-foreground">
                                构建于 {buildTime}
                              </p>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                快照创建于 {snapshotTime}
                              </p>
                            </div>
                            <StatusBadge
                              tone={
                                item.isCurrent
                                  ? "success"
                                  : item.build.state === "succeeded"
                                    ? "neutral"
                                    : "danger"
                              }
                              dot
                              className="shrink-0"
                            >
                              {statusLabel}
                            </StatusBadge>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-foreground">
                            <span className="rounded border border-border/70 bg-muted px-1.5 py-0.5">
                              {formatBuildPrefix(item.build.buildNo)}
                            </span>
                            <span className="rounded border border-border/70 bg-muted px-1.5 py-0.5">
                              {formatSnapshotPrefix(item.snapshot.snapshotNo)}
                            </span>
                          </div>
                          <p className="text-[11px] text-secondary-foreground">
                            {summaryRows(item.snapshot.summary)
                              .filter((r) =>
                                ["可见文档", "导航树", "固定素材版本"].includes(
                                  r.label,
                                ),
                              )
                              .map((r) => `${r.label} ${r.value}`)
                              .join(" · ")}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              发起人{" "}
                              <span className="font-medium text-foreground">
                                {item.build.createdByDisplayName ??
                                  "已移除成员"}
                              </span>
                            </span>
                            <span>·</span>
                            <span>
                              制品
                              {item.artifactStatus === "available"
                                ? "保留完整"
                                : item.artifactStatus === "unavailable"
                                  ? "缺失或损坏"
                                  : "未生成"}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            激活记录 {item.activations.length} · 回滚记录{" "}
                            {item.rollbacks.length}
                          </p>
                          {item.rollbacks.length > 0 ? (
                            <ul className="space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-2 text-[11px]">
                              {item.rollbacks.map((rb) => (
                                <li
                                  key={rb.rollbackId}
                                  className="flex flex-wrap items-center justify-between gap-2"
                                >
                                  <span className="min-w-0 text-secondary-foreground">
                                    回滚于{" "}
                                    {new Date(rb.rolledBackAt).toLocaleString(
                                      "zh-CN",
                                    )}
                                    {rb.reason ? ` · ${rb.reason}` : ""}
                                  </span>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    disabled={busy || deleting || disabled}
                                    aria-label="删除回滚记录"
                                    onClick={() =>
                                      setDeleteRollbackTarget({
                                        buildNo: item.build.buildNo,
                                        rollback: rb,
                                      })
                                    }
                                  >
                                    <ConsoleIcon name="delete" size={13} />
                                    删除回滚记录
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={
                                busy ||
                                deleting ||
                                comparing ||
                                disabled ||
                                !item.rollbackEligible
                              }
                              title={
                                disabled
                                  ? "仅项目管理员或站点负责人可回滚"
                                  : undefined
                              }
                              onClick={() => void compare(item.build.buildId)}
                            >
                              <ConsoleIcon name="history" size={14} />
                              比较并回滚此制品
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={
                                busy ||
                                deleting ||
                                comparing ||
                                disabled ||
                                item.isCurrent ||
                                !["succeeded", "failed"].includes(
                                  item.build.state,
                                )
                              }
                              title={
                                item.isCurrent
                                  ? "当前激活构建不可删除"
                                  : !["succeeded", "failed"].includes(
                                        item.build.state,
                                      )
                                    ? "进行中的构建不可删除"
                                    : disabled
                                      ? "仅项目管理员或站点负责人可删除"
                                      : "删除此发布历史记录"
                              }
                              onClick={() => setDeleteBuildTarget(item)}
                            >
                              <ConsoleIcon name="delete" size={14} />
                              删除历史
                            </Button>
                            {item.disabledReason ? (
                              <span className="text-[11px] text-muted-foreground">
                                {reasons[item.disabledReason]}
                              </span>
                            ) : null}
                          </div>
                          <details className="text-[11px] text-secondary-foreground">
                            <summary className="cursor-pointer font-medium">
                              查看精确制品与切换历史
                            </summary>
                            <pre
                              tabIndex={0}
                              aria-label={`历史制品 ${buildTime} 精确 JSON`}
                              className="mt-2 max-h-64 overflow-auto rounded-xl bg-foreground p-2.5 text-[10px] leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                            >
                              {JSON.stringify(
                                {
                                  artifact: item.build.artifact,
                                  activations: item.activations,
                                  rollbacks: item.rollbacks,
                                },
                                null,
                                2,
                              )}
                            </pre>
                          </details>
                        </article>
                      );
                    })}
                  </div>
                )}
                {history.nextCursor ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    disabled={busy || comparing}
                    onClick={() => void load(history.nextCursor!)}
                  >
                    下一页发布历史
                  </Button>
                ) : null}
              </>
            );
          })()
        : null}
      {comparing ? (
        <p
          role="status"
          className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"
        >
          <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          正在核对双方历史制品…
        </p>
      ) : null}
      {comparison ? (
        <div className="mt-4 space-y-4 rounded-xl border border-primary/25 bg-accent/40 p-3 sm:p-4">
          <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ConsoleIcon
              name="compare_arrows"
              size={16}
              className="text-primary"
            />
            回滚快照差异审查
          </h4>
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
            {[
              {
                label: "当前线上",
                p: comparison.current,
                b: comparison.currentBuild,
              },
              {
                label: "历史回滚目标",
                p: comparison.target,
                b: comparison.targetBuild,
              },
            ].map(({ label, p, b }, index) => (
              <div key={label} className="contents">
                {index === 1 ? (
                  <div
                    aria-hidden="true"
                    className="flex items-center justify-center text-muted-foreground"
                  >
                    <ConsoleIcon name="arrow_forward" size={18} />
                  </div>
                ) : null}
                <article className="min-w-0 space-y-2 rounded-xl border border-border bg-surface p-3">
                  <div>
                    <h5 className="text-xs font-semibold text-foreground">
                      {label}
                    </h5>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      构建于 {new Date(b.createdAt).toLocaleString("zh-CN")} ·
                      快照于 {new Date(p.createdAt).toLocaleString("zh-CN")}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-foreground">
                    <span className="rounded border border-border/70 bg-muted px-1.5 py-0.5">
                      {formatSnapshotPrefix(p.snapshotNo)}
                    </span>
                    <span className="rounded border border-border/70 bg-muted px-1.5 py-0.5">
                      {formatBuildPrefix(b.buildNo)}
                    </span>
                    {b.artifact?.sha256 ? (
                      <CopyableId
                        value={b.artifact.sha256}
                        label={`${label}制品 SHA-256`}
                        prefix="SHA-256"
                      />
                    ) : (
                      <span className="text-[10px] text-muted-foreground">
                        SHA-256 缺失
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-secondary-foreground">
                    {summaryRows(p.summary)
                      .map((r) => `${r.label} ${r.value}`)
                      .join(" · ")}
                  </p>
                  <details className="mt-2 text-[11px] text-secondary-foreground">
                    <summary className="cursor-pointer font-medium">
                      查看完整冻结快照与主题
                    </summary>
                    <pre
                      tabIndex={0}
                      aria-label={`${label}冻结快照与主题 JSON`}
                      className="mt-2 max-h-64 overflow-auto rounded-xl bg-foreground p-2.5 text-[10px] leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                    >
                      {JSON.stringify(
                        {
                          manifest: p.manifest,
                          effectiveTheme: p.effectiveTheme,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </article>
              </div>
            ))}
          </div>
          <p className="text-xs text-secondary-foreground">
            内容、导航和完整主题差异：
            {activationChanges(comparison.current, comparison.target).join(
              "、",
            ) || "一致，仅切换精确制品"}
          </p>
          <div className="rounded-xl border border-border bg-surface p-3 text-xs">
            <h5 className="text-xs font-semibold text-foreground">
              文档修订与路由变化
            </h5>
            {documentChanges.length ? (
              <ul className="mt-2 space-y-1 break-words text-secondary-foreground">
                {documentChanges.map((change, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground" />
                    {change}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-muted-foreground">
                文档固定修订与路由一致。
              </p>
            )}
          </div>
          <div className="space-y-1.5 rounded-xl border border-border bg-surface p-3 text-xs text-secondary-foreground">
            <h5 className="text-xs font-semibold text-foreground">
              访问配置与 Audience 分类
            </h5>
            <p className="break-all font-mono text-[10px]">
              当前：{JSON.stringify(comparison.currentPolicy)}
            </p>
            <p className="break-all font-mono text-[10px]">
              目标：{JSON.stringify(comparison.targetPolicy)}
            </p>
            <p
              className={
                comparison.policyChanged
                  ? "rounded-lg border border-warning-border bg-warning-surface p-2 text-warning-surface-foreground"
                  : "text-muted-foreground"
              }
            >
              {comparison.policyChanged
                ? "访问配置或内容分类有变化，回滚前必须额外确认。"
                : "访问配置与内容分类一致。"}{" "}
              Audience 是分类标签；历史风险确认固定于快照。
            </p>
          </div>
          <Button
            type="button"
            disabled={busy || disabled}
            title={disabled ? "仅项目管理员或站点负责人可回滚" : undefined}
            onClick={() => setConfirm(true)}
          >
            <ConsoleIcon name="restore" size={15} />
            重新激活历史制品
          </Button>
        </div>
      ) : null}
      {confirm && comparison ? (
        <Dialog
          open={confirm}
          onOpenChange={(open) => {
            if (!busy) setConfirm(open);
          }}
        >
          <DialogContent
            layout="panel"
            size="lg"
            showCloseButton={!busy}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle>确认回滚历史制品</DialogTitle>
              <DialogDescription>
                回滚复用完整历史包，不重新构建；源草稿与未发布审核保持独立。已移除历史
                URL 不保证自动重定向。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5 text-secondary-foreground">
                  <span>
                    从（
                    {new Date(comparison.currentBuild.createdAt).toLocaleString(
                      "zh-CN",
                    )}
                    ）
                  </span>
                  <span className="font-medium text-foreground">
                    {formatBuildPrefix(comparison.currentBuild.buildNo)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                  <span>
                    切换至（
                    {new Date(comparison.targetBuild.createdAt).toLocaleString(
                      "zh-CN",
                    )}
                    ）
                  </span>
                  <span>
                    {formatBuildPrefix(comparison.targetBuild.buildNo)}
                  </span>
                </div>
              </div>
              {comparison.policyChanged ? (
                <Label
                  htmlFor="rollback-policy-ack"
                  className="flex items-start gap-2 rounded-xl border border-warning-border bg-warning-surface p-3 text-[13px] leading-relaxed text-warning-surface-foreground"
                >
                  <Checkbox
                    id="rollback-policy-ack"
                    className="mt-0.5"
                    checked={policy}
                    disabled={busy || !!pendingBody.current}
                    onCheckedChange={(checked) => setPolicy(checked === true)}
                  />
                  我已核对访问配置与 Audience
                  分类差异，确认回滚后的公开内容范围。
                </Label>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="rollback-reason">
                  回滚原因（选填，最多 500 字）
                </Label>
                <Textarea
                  id="rollback-reason"
                  rows={3}
                  value={reason}
                  maxLength={500}
                  disabled={busy || !!pendingBody.current}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={busy || (comparison.policyChanged && !policy)}
                onClick={() => void rollback()}
              >
                {busy ? "回滚中…" : "确认回滚"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {deleteBuildTarget ? (
        <Dialog
          open={Boolean(deleteBuildTarget)}
          onOpenChange={(open) => {
            if (!open && !deleting) setDeleteBuildTarget(null);
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!deleting}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle>
                确认删除{formatBuildPrefix(deleteBuildTarget.build.buildNo)}
                历史记录
              </DialogTitle>
              <DialogDescription>
                删除后将一并清理该构建记录、保留制品及其关联的激活与回滚记录，且不可恢复（对应快照仍保留）。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <p className="text-xs text-muted-foreground">
                构建时间：
                {new Date(deleteBuildTarget.build.createdAt).toLocaleString(
                  "zh-CN",
                )}
              </p>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deleting}
                onClick={() => setDeleteBuildTarget(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={() => void removeHistoryBuild()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {deleteRollbackTarget ? (
        <Dialog
          open={Boolean(deleteRollbackTarget)}
          onOpenChange={(open) => {
            if (!open && !deleting) setDeleteRollbackTarget(null);
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!deleting}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle>确认删除回滚记录</DialogTitle>
              <DialogDescription>
                将永久移除 {formatBuildPrefix(deleteRollbackTarget.buildNo)}{" "}
                的这条回滚记录，不影响当前线上服务。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <p className="text-xs text-muted-foreground">
                回滚时间：
                {new Date(
                  deleteRollbackTarget.rollback.rolledBackAt,
                ).toLocaleString("zh-CN")}
                {deleteRollbackTarget.rollback.reason
                  ? ` · 原因：${deleteRollbackTarget.rollback.reason}`
                  : ""}
              </p>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deleting}
                onClick={() => setDeleteRollbackTarget(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={() => void removeRollback()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </Section>
  );
}
