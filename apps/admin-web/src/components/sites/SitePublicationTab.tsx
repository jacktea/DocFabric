import { randomId } from "../../utils/randomId.ts";
import { PublicationReferenceDiagnostics } from "./PublicationReferenceDiagnostics.tsx";
import type { SiteRequestError } from "../../services/siteService.ts";
import { PublicationHistoryPanel } from "./PublicationHistoryPanel.tsx";
import { PublicationBuildPanel } from "./PublicationBuildPanel.tsx";
import { OpenLiveSiteButton } from "./OpenLiveSiteButton.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  type PublicationSnapshot,
  type PublicationSnapshotDetail,
  type Site,
} from "../../services/siteService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from "@docfabric/ui";
import {
  AsyncState,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { InlineAudienceRiskBlock } from "./SiteAccessTab.tsx";
import {
  coverageFromFlagged,
  hasAudienceRiskIssue,
  riskState,
} from "./siteAccess.ts";
import type { SiteAudienceRisk } from "../../services/siteService.ts";
import {
  chronologicalIndexMap,
  issueLabel,
  manifestOutline,
  snapshotSequenceMap,
  summaryRows,
} from "./sitePublications.ts";

const TOKEN_LABELS: Record<string, string> = {
  brandPrimary: "品牌主色",
  pageBackground: "页面背景",
  bodyText: "正文文字",
  bodyLink: "正文链接",
  sidebarBackground: "侧栏背景",
  mutedText: "弱化文字",
  borderDivider: "分割线",
  containerBackground: "容器背景",
};

/** Publication workspace (P3-T005/P3-T006/P3-T008/P3-T009). Snapshots are
 * immutable release inputs; builds are candidates; only explicit activation
 * switches the live pointer, and rollback reuses a retained artifact. */
export function SitePublicationTab({
  site,
  onSiteUpdated,
  onOpenAccessTab,
  onOpenEntrypoints,
}: {
  site: Tagged<Site>;
  onSiteUpdated?: (updated: Tagged<Site>) => void;
  onOpenAccessTab?: () => void;
  onOpenEntrypoints?: () => void;
}) {
  const { site: client } = useConsoleServices();
  const [activePublication, setActivePublication] = useState(
    site.value.currentPublicationId,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SiteRequestError | null>(null);
  const [issues, setIssues] = useState<{ pointer: string; code: string }[]>([]);
  const [snapshots, setSnapshots] = useState<PublicationSnapshot[]>([]);
  const [selected, setSelected] = useState<PublicationSnapshotDetail | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [pendingRisk, setPendingRisk] = useState<SiteAudienceRisk | null>(null);
  const [riskLoading, setRiskLoading] = useState(false);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [historyNonce, setHistoryNonce] = useState(0);
  const [buildNonce, setBuildNonce] = useState(0);
  const [activeBuildId, setActiveBuildId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    snapshot: PublicationSnapshot;
    number?: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showManifest, setShowManifest] = useState(false);
  const seq = useRef(0);
  const riskSeq = useRef(0);
  const activeRef = useRef(activePublication);
  const fallbackSnapshotSeq = useMemo(
    () => chronologicalIndexMap(snapshots, (item) => item.publicationId),
    [snapshots],
  );
  const snapshotSeq = useMemo(
    () => snapshotSequenceMap(snapshots, fallbackSnapshotSeq),
    [snapshots, fallbackSnapshotSeq],
  );
  const orderedSnapshots = useMemo(
    () =>
      [...snapshots].sort(
        (a, b) =>
          (b.snapshotNo ?? snapshotSeq.get(b.publicationId) ?? 0) -
          (a.snapshotNo ?? snapshotSeq.get(a.publicationId) ?? 0),
      ),
    [snapshots, snapshotSeq],
  );
  // The user-confirmed snapshot stays selected across refreshes: a reload must
  // not silently substitute the newest snapshot for the reviewed candidate.
  const selectedRef = useRef<string | null>(null);
  // A snapshot generation key survives retries but never survives a remounted
  // or reloaded view: reusing a previous session's key would replay an older
  // snapshot instead of generating from the current draft context.
  const pendingSnapshotKey = useRef<string | null>(null);
  const pendingRiskConfirmKey = useRef<string | null>(null);
  const siteId = site.value.siteId;
  const administrator = site.value.authorization.role === "administrator";
  const canPublish =
    administrator ||
    site.value.ownerUserId === site.value.authorization.principalId;
  const archived = site.value.lifecycle === "archived";
  useEffect(() => {
    setActivePublication(site.value.currentPublicationId);
  }, [siteId, site.value.currentPublicationId]);
  useEffect(() => {
    // Identity change is a new publication context: a pending generation key
    // or a previously selected snapshot must never leak across Sites.
    pendingSnapshotKey.current = null;
    selectedRef.current = null;
  }, [siteId]);
  useEffect(() => {
    activeRef.current = activePublication;
  }, [activePublication]);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [items, current] = await Promise.all([
        client.publications(siteId),
        client.get(siteId),
      ]);
      if (n !== seq.current) return;
      setActivePublication(current.value.currentPublicationId);
      const seqMap = snapshotSequenceMap(
        items,
        chronologicalIndexMap(items, (item) => item.publicationId),
      );
      const sortedItems = [...items].sort(
        (a, b) =>
          (b.snapshotNo ?? seqMap.get(b.publicationId) ?? 0) -
          (a.snapshotNo ?? seqMap.get(a.publicationId) ?? 0),
      );
      setSnapshots(sortedItems);
      if (sortedItems.length > 0) {
        const preferred =
          sortedItems.find(
            (item) => item.publicationId === selectedRef.current,
          ) ?? sortedItems[0];
        const detail = await client.publication(
          siteId,
          preferred.publicationId,
        );
        if (n !== seq.current) return;
        selectedRef.current = detail.value.publicationId;
        setSelected(detail.value);
      } else {
        selectedRef.current = null;
        setSelected(null);
      }
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, siteId]);
  // Refresh the live pointer after activation or rollback. Activation also
  // remounts the history panel so its "当前激活" strip is never stale; rollback
  // reloads history itself and keeps its success message.
  const syncActive = useCallback(
    (bumpHistory: boolean) => {
      const n = seq.current;
      void client
        .get(siteId)
        .then((r) => {
          if (n !== seq.current || r.value.siteId !== siteId) return;
          const next = r.value.currentPublicationId;
          if (next === activeRef.current) return;
          activeRef.current = next;
          setActivePublication(next);
          if (bumpHistory) setHistoryNonce((value) => value + 1);
          onSiteUpdated?.(r);
        })
        .catch(() => {
          if (n === seq.current)
            setError(new Error("无法刷新当前线上指针，请重新加载。"));
        });
    },
    [client, onSiteUpdated, siteId],
  );
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const loadPendingRisk = useCallback(async () => {
    if (site.value.draft.accessMode !== "public") {
      setPendingRisk(null);
      setRiskError(null);
      setRiskLoading(false);
      return;
    }
    const n = ++riskSeq.current;
    setRiskLoading(true);
    setRiskError(null);
    try {
      const res = await client.audienceRisk(siteId);
      if (n !== riskSeq.current) return;
      setPendingRisk(res.value);
    } catch (e) {
      if (n !== riskSeq.current) return;
      setPendingRisk(null);
      setRiskError(e instanceof Error ? e.message : "检查失败");
    } finally {
      if (n === riskSeq.current) setRiskLoading(false);
    }
  }, [client, site.value.draft.accessMode, siteId]);

  const generate = useCallback(async () => {
    setBusy(true);
    setError(null);
    setIssues([]);
    const riskKind = pendingRisk ? riskState(pendingRisk).kind : null;
    const mustConfirmRisk =
      site.value.draft.accessMode === "public" &&
      (riskKind === "unconfirmed" || riskKind === "stale") &&
      pendingRisk !== null;
    try {
      if (mustConfirmRisk) {
        if (!administrator || !riskAcknowledged) {
          setBusy(false);
          return;
        }
        pendingRiskConfirmKey.current ??= `pub-risk-${siteId}-${randomId()}`
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 128);
        try {
          await client.confirmAudienceRisk(
            siteId,
            coverageFromFlagged(pendingRisk.flagged),
            pendingRiskConfirmKey.current,
          );
          pendingRiskConfirmKey.current = null;
        } catch (confirmErr) {
          const cStatus = (confirmErr as Error & { status?: number }).status;
          if (cStatus !== undefined && cStatus < 500) {
            pendingRiskConfirmKey.current = null;
          }
          setRiskError(
            confirmErr instanceof Error
              ? confirmErr.message
              : "公开风险确认失败",
          );
          if (cStatus === 422 || cStatus === 409) {
            setRiskAcknowledged(false);
            void loadPendingRisk();
          }
          setBusy(false);
          return;
        }
      }

      pendingSnapshotKey.current ??= `pb-snap-${siteId}-${randomId()}`
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 128);
      const created = await client.createPublication(
        siteId,
        pendingSnapshotKey.current,
      );
      const detail = await client.publication(
        siteId,
        created.value.publicationId,
      );
      pendingSnapshotKey.current = null;
      selectedRef.current = detail.value.publicationId;
      setSelected(detail.value);
      setConfirming(false);
      setShowManifest(false);
      await load();
    } catch (e) {
      const err = e as Error & { issues?: { pointer: string; code: string }[] };
      // Retain the key only for transport/5xx failures so an explicit retry
      // replays instead of stacking a second snapshot.
      const status = (e as Error & { status?: number }).status;
      if (status !== undefined && status < 500)
        pendingSnapshotKey.current = null;
      if (status === 422 && hasAudienceRiskIssue(err.issues)) {
        // Concurrent exposure change between risk confirmation and snapshot
        // lock: keep the dialog open and refresh the exact exposure scope.
        setRiskAcknowledged(false);
        setConfirming(true);
        void loadPendingRisk();
        return;
      }
      setIssues(err.issues ?? []);
      if (e instanceof Error) setError(e);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }, [
    administrator,
    client,
    load,
    loadPendingRisk,
    pendingRisk,
    riskAcknowledged,
    site.value.draft.accessMode,
    siteId,
  ]);
  const removeSnapshot = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await client.deletePublication(
        siteId,
        deleteTarget.snapshot.publicationId,
      );
      if (selectedRef.current === deleteTarget.snapshot.publicationId) {
        selectedRef.current = null;
      }
      setDeleteTarget(null);
      setHistoryNonce((value) => value + 1);
      await load();
    } catch (e) {
      setDeleteTarget(null);
      if (e instanceof Error) setError(e);
    } finally {
      setDeleting(false);
    }
  }, [client, deleteTarget, load, siteId]);
  const status = (error as (Error & { status?: number }) | null)?.status;
  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载发布快照…"
      />
    );
  if (status === 403)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看发布快照"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  const activeSnapshot = snapshots.find(
    (item) => item.publicationId === activePublication,
  );
  const activeSeq =
    site.value.currentSnapshotNo ??
    activeSnapshot?.snapshotNo ??
    (activePublication ? snapshotSeq.get(activePublication) : undefined);
  const selectedSeq =
    selected?.snapshotNo ??
    (selected ? snapshotSeq.get(selected.publicationId) : undefined);
  return (
    <div className="space-y-3.5">
      <Section
        title="发布记录"
        description="从当前草稿配置与精确已批准修订生成不可变的发布版本快照。生成不激活；选择快照后可构建候选制品，核对结果后显式激活，或在排队前选择无告警自动激活。"
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || loading}
              onClick={() => void load()}
            >
              <ConsoleIcon name="refresh" size={14} />
              刷新发布记录
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || archived || !canPublish}
              title={
                !canPublish
                  ? "仅项目管理员或站点负责人可生成发布快照"
                  : archived
                    ? "站点已归档"
                    : undefined
              }
              onClick={() => {
                setIssues([]);
                setError(null);
                setRiskAcknowledged(false);
                setRiskError(null);
                pendingRiskConfirmKey.current = null;
                setConfirming(true);
                void loadPendingRisk();
              }}
            >
              <ConsoleIcon name="add_photo_alternate" size={15} />
              生成快照
            </Button>
          </>
        }
      >
        {!canPublish && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
            <ConsoleIcon name="lock" size={14} className="mt-0.5 shrink-0" />
            当前账号可查看发布记录；生成快照、构建、激活与回滚限项目管理员或站点负责人。
          </div>
        )}
        {archived && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground">
            <ConsoleIcon name="archive" size={14} className="mt-0.5 shrink-0" />
            站点已归档：快照、构建与切换记录保持只读，不能新建或激活。
          </div>
        )}

        {/* 三步发布链路步骤条：发布快照 → 候选构建 → 线上生效版本 */}
        <nav
          aria-label="发布流程步骤"
          data-testid="publication-flow-stepper"
          className="mb-4 rounded-xl border border-border bg-muted/30 px-4 py-3"
        >
          <ol className="grid gap-2 sm:grid-cols-3 sm:gap-3">
            {[
              {
                step: 1,
                title: "发布快照",
                detail: selectedSeq
                  ? `已选定快照 #${selectedSeq}`
                  : orderedSnapshots.length > 0
                    ? `共 ${orderedSnapshots.length} 份快照`
                    : "生成不可变快照",
                done: orderedSnapshots.length > 0,
                current: orderedSnapshots.length === 0,
              },
              {
                step: 2,
                title: "候选构建",
                detail: activeBuildId
                  ? "已有构建候选制品"
                  : selected
                    ? "针对选定快照构建候选"
                    : "选择快照后排队构建",
                done: Boolean(activeBuildId) || Boolean(activePublication),
                current:
                  orderedSnapshots.length > 0 &&
                  !activePublication &&
                  !activeBuildId,
              },
              {
                step: 3,
                title: "线上生效版本",
                detail: activePublication
                  ? activeSeq
                    ? `当前线上版本：#${activeSeq}`
                    : "已激活线上版本"
                  : "核对差异并显式激活",
                done: Boolean(activePublication),
                current: Boolean(activeBuildId) && !activePublication,
              },
            ].map((item, idx) => (
              <li
                key={item.step}
                aria-current={item.current ? "step" : undefined}
                className="flex min-w-0 items-center gap-2.5"
              >
                <span
                  aria-hidden="true"
                  className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums ${
                    item.done
                      ? "border-primary/40 bg-accent text-primary"
                      : item.current
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-surface text-muted-foreground"
                  }`}
                >
                  {item.done ? "✓" : item.step}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                    <span>{item.title}</span>
                    {idx < 2 && (
                      <ConsoleIcon
                        name="arrow_forward"
                        size={13}
                        className="hidden text-muted-foreground sm:inline"
                      />
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {item.detail}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </nav>

        {/* Current live pointer and the frozen head it refers to. */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-accent text-primary">
              <ConsoleIcon name="cloud_done" size={16} />
            </span>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-xs">
              <span className="font-medium text-muted-foreground">
                当前线上版本
              </span>
              {activePublication ? (
                <>
                  <span className="text-sm font-semibold text-foreground tabular-nums">
                    {activeSeq ? `#${activeSeq}` : "已上线"}
                  </span>
                  {activeSnapshot ? (
                    <span className="text-muted-foreground">
                      {new Date(activeSnapshot.createdAt).toLocaleString(
                        "zh-CN",
                      )}
                      {" · "}可见 {activeSnapshot.summary.visible}
                      {activeSnapshot.summary.hidden > 0
                        ? ` · 隐藏 ${activeSnapshot.summary.hidden}`
                        : ""}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-sm font-semibold text-foreground">
                  尚无激活的发布版本
                </span>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <OpenLiveSiteButton
              site={site.value}
              size="xs"
              hideUrlLine
              testId="publication-live"
              onOpenEntrypoints={onOpenEntrypoints}
            />
            {!activePublication ? (
              <StatusBadge tone="neutral" dot>
                尚未上线
              </StatusBadge>
            ) : null}
          </div>
        </div>

        {error ? (
          <div
            className="mb-4 space-y-2 rounded-xl border border-destructive-border bg-destructive-surface p-4 text-destructive-surface-foreground"
            role="alert"
          >
            {!error.referenceProblem && (
              <p className="text-sm font-medium">{error.message}</p>
            )}
            {error.referenceProblem ? (
              <PublicationReferenceDiagnostics
                projectId={site.value.projectId}
                items={error.referenceProblem.referenceDiagnostics}
                truncated={error.referenceProblem.diagnosticsTruncated}
                transient
              />
            ) : issues.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-xs">
                {issues.map((issue) => (
                  <li key={`${issue.pointer}:${issue.code}`}>
                    {issueLabel(issue.pointer, issue.code)}
                  </li>
                ))}
              </ul>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void (error.referenceProblem ? generate() : load())
              }
            >
              重试
            </Button>
          </div>
        ) : null}

        <div className="grid gap-5 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <section className="h-fit rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between border-b border-border pb-2.5">
              <h3 className="text-sm font-semibold text-foreground">
                不可变快照
              </h3>
              <span className="text-xs tabular-nums text-muted-foreground">
                {snapshots.length} 份
              </span>
            </div>
            {orderedSnapshots.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                尚无快照。生成第一份快照后在此列出。
              </p>
            ) : (
              <div
                role="region"
                aria-label="不可变快照列表"
                tabIndex={0}
                className="mt-2 max-h-[32rem] overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
              >
                <ul className="space-y-2">
                  {orderedSnapshots.map((snapshot) => {
                    const isSelected =
                      selected?.publicationId === snapshot.publicationId;
                    const isActive =
                      snapshot.publicationId === activePublication;
                    const number =
                      snapshot.snapshotNo ??
                      snapshotSeq.get(snapshot.publicationId);
                    return (
                      <li
                        key={snapshot.publicationId}
                        className={`flex items-start gap-1.5 rounded-xl border transition-colors ${
                          isSelected
                            ? "border-primary/35 bg-accent"
                            : "border-border/70 hover:bg-muted/60"
                        }`}
                      >
                        <button
                          type="button"
                          data-publication-id={snapshot.publicationId}
                          className="min-w-0 flex-1 rounded-xl px-3 py-2.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          aria-pressed={isSelected}
                          onClick={() => {
                            void client
                              .publication(siteId, snapshot.publicationId)
                              .then((detail) => {
                                selectedRef.current =
                                  detail.value.publicationId;
                                setSelected(detail.value);
                                setShowManifest(false);
                              })
                              .catch((e: unknown) => {
                                setError(
                                  e instanceof Error
                                    ? e
                                    : new Error("加载失败"),
                                );
                              });
                          }}
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              快照 #{number ?? "—"}
                            </span>
                            {isActive && (
                              <StatusBadge tone="success" className="shrink-0">
                                线上
                              </StatusBadge>
                            )}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {new Date(snapshot.createdAt).toLocaleString(
                              "zh-CN",
                            )}
                          </span>
                          <span className="mt-0.5 block text-xs text-secondary-foreground">
                            可见 {snapshot.summary.visible} · 隐藏{" "}
                            {snapshot.summary.hidden}
                          </span>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="mt-2 mr-2 shrink-0 text-muted-foreground hover:text-destructive"
                          disabled={
                            busy ||
                            deleting ||
                            isActive ||
                            archived ||
                            !canPublish
                          }
                          aria-label={`删除快照 #${number ?? ""}`}
                          title={
                            isActive
                              ? "当前线上正在使用此快照，无法删除"
                              : archived
                                ? "站点已归档"
                                : !canPublish
                                  ? "仅项目管理员或站点负责人可删除"
                                  : "删除快照"
                          }
                          onClick={() => setDeleteTarget({ snapshot, number })}
                        >
                          <ConsoleIcon name="delete" size={14} />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>

          <section className="min-w-0 space-y-4">
            {selected ? (
              <>
                {/* 选中快照紧凑概览卡：核心指标常显，零值诊断/主题令牌/Manifest 按需折叠 */}
                <div className="rounded-xl border border-border bg-surface p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {selectedSeq
                          ? `快照 #${selectedSeq}`
                          : "选定快照（不可变）"}
                      </h3>
                      {selected.publicationId === activePublication ? (
                        <StatusBadge tone="success" dot>
                          当前线上
                        </StatusBadge>
                      ) : null}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      生成于{" "}
                      {new Date(selected.createdAt).toLocaleString("zh-CN")}
                    </span>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-secondary-foreground">
                    <span>
                      可见文档{" "}
                      <strong className="font-semibold text-foreground">
                        {selected.summary.visible}
                      </strong>
                    </span>
                    <span
                      className={
                        selected.summary.hidden > 0
                          ? "text-warning-surface-foreground"
                          : undefined
                      }
                    >
                      隐藏{" "}
                      <strong className="font-semibold">
                        {selected.summary.hidden}
                      </strong>
                    </span>
                    <span>
                      导航树{" "}
                      <strong className="font-semibold text-foreground">
                        {selected.summary.navigationTrees}
                      </strong>
                    </span>
                    <span>
                      语言{" "}
                      <strong className="font-semibold text-foreground">
                        {manifestOutline(selected).locales.join(" / ") || "—"}
                      </strong>
                    </span>
                  </div>
                  {(() => {
                    const nonZeroWarnings = summaryRows(
                      selected.summary,
                    ).filter(
                      (row) =>
                        row.value > 0 &&
                        ![
                          "来源引用（去重前）",
                          "候选文档（去重后）",
                          "可见文档",
                          "导航树",
                          "文档链接（已解析）",
                          "段落摘录（总数）",
                          "可用摘录",
                          "固定 Snippet",
                          "固定素材版本",
                        ].includes(row.label),
                    );
                    if (nonZeroWarnings.length === 0) return null;
                    return (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-warning-border bg-warning-surface px-2.5 py-1.5 text-xs text-warning-surface-foreground">
                        <ConsoleIcon
                          name="warning"
                          size={13}
                          className="shrink-0"
                        />
                        <span>
                          {nonZeroWarnings
                            .map((r) => `${r.label} ${r.value}`)
                            .join(" · ")}
                        </span>
                      </div>
                    );
                  })()}
                  <details className="mt-3 border-t border-border/70 pt-2.5 text-xs">
                    <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                      查看完整计数、冻结主题令牌与 Manifest
                    </summary>
                    <div className="mt-3 space-y-4">
                      <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {summaryRows(selected.summary).map((row) => (
                          <div key={row.label} className="min-w-0">
                            <dt
                              className="text-xs text-muted-foreground"
                              title={row.hint}
                            >
                              {row.label}
                            </dt>
                            <dd className="mt-0.5 text-sm font-semibold text-foreground">
                              {row.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                      <div className="rounded-xl border border-border bg-muted/40 p-3">
                        <h4 className="text-xs font-semibold text-secondary-foreground">
                          冻结的有效主题令牌（激活基线数据源）
                        </h4>
                        <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          {Object.entries(selected.effectiveTheme).map(
                            ([token, value]) => (
                              <li
                                key={token}
                                className="flex items-center gap-2 text-xs text-secondary-foreground"
                              >
                                <span
                                  aria-hidden="true"
                                  className="size-4 rounded border border-input"
                                  style={{ backgroundColor: value }}
                                />
                                {TOKEN_LABELS[token] ?? token}
                                <span className="font-mono text-xs text-muted-foreground">
                                  {value}
                                </span>
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                      <div className="rounded-xl border border-border bg-muted/30 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold text-foreground">
                            Manifest（Publication V1/V2/V3）
                          </h4>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            aria-expanded={showManifest}
                            onClick={() => setShowManifest(!showManifest)}
                          >
                            {showManifest ? "收起 JSON" : "展开只读 JSON"}
                          </Button>
                        </div>
                        {manifestOutline(selected).routes.length > 0 ? (
                          <p className="mt-2 break-all font-mono text-xs text-muted-foreground">
                            {manifestOutline(selected).routes.join("  ")}
                          </p>
                        ) : null}
                        {showManifest ? (
                          <pre
                            tabIndex={0}
                            aria-label="Publication Manifest JSON"
                            className="mt-3 max-h-96 overflow-auto rounded-xl bg-foreground p-3 text-xs leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                          >
                            {JSON.stringify(selected.manifest, null, 2)}
                          </pre>
                        ) : null}
                        <p className="mt-2 text-xs text-muted-foreground">
                          快照写后不可变：新的批准、素材替换或草稿修改不会改写本记录。
                        </p>
                      </div>
                    </div>
                  </details>
                </div>
                {(selected.referenceDiagnostics ?? []).length > 0 ? (
                  <div className="rounded-xl border border-warning-border bg-warning-surface p-3 text-xs text-warning-surface-foreground">
                    <PublicationReferenceDiagnostics
                      projectId={site.value.projectId}
                      items={selected.referenceDiagnostics ?? []}
                      truncated={selected.diagnosticsTruncated}
                      title="本快照的文档链接与摘录诊断"
                    />
                  </div>
                ) : null}
                <PublicationBuildPanel
                  key={`${siteId}:${selected.publicationId}`}
                  siteId={siteId}
                  publicationId={selected.publicationId}
                  client={client}
                  activeBuildId={activeBuildId}
                  reloadNonce={buildNonce}
                  liveSite={site.value}
                  onOpenEntrypoints={onOpenEntrypoints}
                  onActivated={() => syncActive(true)}
                  onBuildsChanged={() => setHistoryNonce((value) => value + 1)}
                  archived={archived || !canPublish}
                />
              </>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted-foreground">
                <ConsoleIcon name="inventory_2" size={28} />
                <p className="mt-2">选择左侧快照查看构建与激活状态。</p>
              </div>
            )}
          </section>
        </div>
      </Section>

      <PublicationHistoryPanel
        key={`${siteId}:${historyNonce}`}
        siteId={siteId}
        client={client}
        disabled={!canPublish || archived}
        liveSite={site.value}
        onOpenEntrypoints={onOpenEntrypoints}
        onCurrentBuildChange={setActiveBuildId}
        onChanged={() => {
          setBuildNonce((value) => value + 1);
          syncActive(false);
        }}
      />

      {deleteTarget ? (
        <Dialog
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open && !deleting) setDeleteTarget(null);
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
              <DialogTitleWithHelp help="删除后将一并清理该快照关联的非线上构建记录与构建制品，且不可恢复。">
                确认删除快照 #{deleteTarget.number ?? "—"}
              </DialogTitleWithHelp>
            </DialogHeader>
            <DialogBody>
              <p className="text-xs text-muted-foreground">
                生成于{" "}
                {new Date(deleteTarget.snapshot.createdAt).toLocaleString(
                  "zh-CN",
                )}{" "}
                · 可见 {deleteTarget.snapshot.summary.visible} · 隐藏{" "}
                {deleteTarget.snapshot.summary.hidden}
              </p>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={() => void removeSnapshot()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {confirming
        ? (() => {
            const pendingRiskKind = pendingRisk
              ? riskState(pendingRisk).kind
              : null;
            const needsRiskConfirm =
              site.value.draft.accessMode === "public" &&
              (pendingRiskKind === "unconfirmed" ||
                pendingRiskKind === "stale");
            const showRiskBody =
              site.value.draft.accessMode === "public" &&
              (riskLoading ||
                riskError !== null ||
                needsRiskConfirm ||
                pendingRiskKind === "confirmed");
            return (
              <Dialog
                open={confirming}
                onOpenChange={(open) => {
                  if (!busy) setConfirming(open);
                }}
              >
                <DialogContent
                  layout="panel"
                  size={needsRiskConfirm ? "lg" : "md"}
                  showCloseButton={!busy}
                  aria-describedby={undefined}
                >
                  <OverlayFocusRestorer />
                  <DialogHeader>
                    <DialogTitleWithHelp
                      help={`将按当前来源、导航、主题与语言策略冻结一份不可变发布版本，并固定精确已批准修订。生成不会激活，线上指针保持${
                        activePublication
                          ? activeSeq
                            ? `快照 #${activeSeq}`
                            : "当前线上快照"
                          : "无"
                      }。`}
                    >
                      确认生成发布快照
                    </DialogTitleWithHelp>
                  </DialogHeader>
                  <DialogBody>
                    <p
                      data-testid="pub-snapshot-non-kdoc-hint"
                      className="rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground"
                    >
                      {site.value.draft.includeNonKdocFiles !== false
                        ? "本次快照将同时包含内容来源中已批准的非 KDoc 文件与画板（不含草稿；单文件上限 100 MiB，受站点发布包总大小上限约束）。"
                        : "当前已关闭「包含非 KDoc 文件」，本次快照仅包含 KDoc 文档，不包含上传文件与画板。"}
                    </p>
                    {showRiskBody && (
                      <InlineAudienceRiskBlock
                        risk={pendingRisk}
                        loading={riskLoading}
                        error={riskError}
                        administrator={administrator}
                        acknowledged={riskAcknowledged}
                        disabled={busy}
                        ackId="pub-snapshot-risk-ack"
                        onAcknowledgeChange={setRiskAcknowledged}
                        onRetry={() => void loadPendingRisk()}
                        onOpenAccessTab={
                          onOpenAccessTab
                            ? () => {
                                setConfirming(false);
                                onOpenAccessTab();
                              }
                            : undefined
                        }
                      />
                    )}
                  </DialogBody>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirming(false)}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      disabled={
                        busy ||
                        riskLoading ||
                        (needsRiskConfirm &&
                          (!administrator || !riskAcknowledged))
                      }
                      onClick={() => void generate()}
                    >
                      {busy
                        ? "处理中…"
                        : needsRiskConfirm
                          ? "确认风险并生成快照"
                          : "确认生成"}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            );
          })()
        : null}
    </div>
  );
}
