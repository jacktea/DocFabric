import { useEffect, useRef, useState } from "react";
import type {
  ActivationComparison,
  PublicationBuild,
  Site,
  SiteService,
} from "../../services/siteService.ts";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@docfabric/ui";
import {
  CopyableId,
  OverlayFocusRestorer,
  StatusBadge,
} from "../patterns/index.ts";
import { activationChanges, ACTIVATION_WARNINGS } from "./siteActivation.ts";
import { OpenLiveSiteButton } from "./OpenLiveSiteButton.tsx";
import {
  formatBuildPrefix,
  formatSnapshotPrefix,
  summaryRows,
} from "./sitePublications.ts";
const autoLabels: Record<string, string> = {
  not_requested: "排队时未选择自动激活",
  pending: "已勾选，等待构建成功后检查",
  activated: "已自动激活",
  warnings: "存在告警，保留候选等待显式确认",
  superseded: "线上基线已变化，需重新比较后显式激活",
  build_failed: "构建失败，未激活",
  unavailable: "激活准入或制品校验失败，当前线上版本保留",
};
function snapshotCard({
  label,
  tone,
  snapshot,
  candidate,
}: {
  label: string;
  tone: "live" | "candidate";
  snapshot: ActivationComparison["target"] | null;
  candidate: PublicationBuild | null;
}) {
  return (
    <article
      className={`min-w-0 rounded-xl border p-3 ${
        tone === "live"
          ? "border-success-border bg-success-surface/40"
          : "border-primary/25 bg-accent/40"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground">{label}</h4>
        <StatusBadge tone={tone === "live" ? "success" : "accent"} dot>
          {tone === "live" ? "当前线上" : "候选待核对"}
        </StatusBadge>
      </div>
      {snapshot ? (
        <>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            快照于 {new Date(snapshot.createdAt).toLocaleString("zh-CN")}
            {candidate
              ? ` · 构建于 ${new Date(candidate.createdAt).toLocaleString("zh-CN")}`
              : ""}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <CopyableId
              value={snapshot.publicationId}
              label={`${label}快照 ID`}
              prefix={formatSnapshotPrefix(snapshot.snapshotNo)}
            />
            {candidate ? (
              <CopyableId
                value={candidate.buildId}
                label={`${label}构建 ID`}
                prefix={formatBuildPrefix(candidate.buildNo)}
              />
            ) : (
              <span className="text-[10px] text-muted-foreground">
                无精确构建
              </span>
            )}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            {summaryRows(snapshot.summary).map((r) => (
              <div key={r.label} title={r.hint}>
                <dt className="text-muted-foreground">{r.label}</dt>
                <dd className="font-medium text-foreground">{r.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] text-warning-surface-foreground">
            <ConsoleIcon name="warning" size={13} className="mt-0.5 shrink-0" />
            告警：
            {candidate?.warnings
              .map((w) => ACTIVATION_WARNINGS[w] ?? w)
              .join("、") || "无"}
          </p>
          <details className="mt-3 text-[11px] text-secondary-foreground">
            <summary className="cursor-pointer font-medium">
              查看完整固定快照
            </summary>
            <pre
              tabIndex={0}
              aria-label="完整固定快照 JSON"
              className="mt-2 max-h-64 overflow-auto rounded-xl bg-foreground p-2.5 text-[10px] leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
            >
              {JSON.stringify(snapshot.manifest, null, 2)}
            </pre>
          </details>
          <details className="mt-2 text-[11px] text-secondary-foreground">
            <summary className="cursor-pointer font-medium">
              冻结主题与制品摘要
            </summary>
            <pre
              tabIndex={0}
              aria-label="冻结主题与制品摘要 JSON"
              className="mt-2 max-h-64 overflow-auto rounded-xl bg-foreground p-2.5 text-[10px] leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
            >
              {JSON.stringify(
                {
                  effectiveTheme: snapshot.effectiveTheme,
                  artifact: candidate?.artifact,
                },
                null,
                2,
              )}
            </pre>
          </details>
        </>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
          尚无线上 Publication；本次激活会成为第一个线上版本。
        </p>
      )}
    </article>
  );
}
export function PublicationActivationPanel({
  siteId,
  build,
  client,
  disabled,
  liveSite,
  onOpenEntrypoints,
  onActivated,
}: {
  siteId: string;
  build: PublicationBuild;
  client: SiteService;
  disabled: boolean;
  /** Current Site read model for the activation success open-live action. */
  liveSite?: Site;
  onOpenEntrypoints?: () => void;
  onActivated: () => void;
}) {
  const [comparison, setComparison] = useState<ActivationComparison | null>(
      null,
    ),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [confirm, setConfirm] = useState(false),
    [success, setSuccess] = useState(false);
  const generation = useRef(0),
    key = useRef<string | null>(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  useEffect(() => {
    setComparison(null);
    setError(null);
    setSuccess(false);
    key.current = null;
    generation.current++;
  }, [build.buildId]);
  const load = async () => {
    const n = ++generation.current;
    setLoading(true);
    setComparison(null);
    setError(null);
    setSuccess(false);
    key.current = null;
    try {
      const r = await client.activationComparison(siteId, build.buildId);
      if (alive.current && n === generation.current) setComparison(r.value);
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(e instanceof Error ? e.message : "比较加载失败");
    } finally {
      if (alive.current && n === generation.current) setLoading(false);
    }
  };
  const activate = async () => {
    if (!comparison) return;
    setBusy(true);
    setError(null);
    key.current ??= `activate-${crypto.randomUUID()}`;
    try {
      await client.activate(
        siteId,
        build.buildId,
        comparison.comparisonToken,
        key.current,
      );
      if (!alive.current) return;
      setConfirm(false);
      setComparison(null);
      setSuccess(true);
      onActivated();
    } catch (e) {
      if (!alive.current) return;
      setConfirm(false);
      setError(e instanceof Error ? e.message : "激活失败");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500) {
        setComparison(null);
        key.current = null;
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <section
      aria-label="发布详情与激活"
      className="space-y-4 rounded-xl border border-border bg-surface p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ConsoleIcon
              name="compare_arrows"
              size={17}
              className="text-primary"
            />
            发布详情与激活
          </h3>
          <p className="mt-1 text-xs text-secondary-foreground">
            核对成功候选的内容、导航、素材与主题；确认后原子切换至本
            Publication。
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || busy}
          onClick={() => void load()}
        >
          <ConsoleIcon name="compare_arrows" size={14} />
          {loading ? "正在比较…" : "比较当前与候选"}
        </Button>
      </div>
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface p-3 text-sm text-destructive-surface-foreground"
        >
          {error}。请重新比较；当前线上指针由服务端原子保护。
        </div>
      ) : null}
      {success ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-success-border bg-success-surface p-3 text-sm text-success-surface-foreground"
        >
          <ConsoleIcon name="check_circle" size={16} className="shrink-0" />
          <span className="min-w-0 flex-1">
            激活成功，线上指针已切换至精确成功候选。
          </span>
          {liveSite ? (
            <OpenLiveSiteButton
              site={liveSite}
              compact
              size="xs"
              testId="activation-live"
              onOpenEntrypoints={onOpenEntrypoints}
            />
          ) : null}
        </div>
      ) : null}
      {comparison ? (
        <>
          <p className="flex items-center gap-1.5 text-xs text-secondary-foreground">
            <ConsoleIcon
              name="flag"
              size={13}
              className="text-muted-foreground"
            />
            {autoLabels[comparison.autoActivationStatus]}
          </p>
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
            {snapshotCard({
              label: "当前线上",
              tone: "live",
              snapshot: comparison.current,
              candidate: comparison.currentBuild,
            })}
            <div
              aria-hidden="true"
              className="flex items-center justify-center text-muted-foreground"
            >
              <ConsoleIcon name="arrow_forward" size={18} />
            </div>
            {snapshotCard({
              label: "目标候选",
              tone: "candidate",
              snapshot: comparison.target,
              candidate: comparison.targetBuild,
            })}
          </div>
          <div className="rounded-xl border border-primary/25 bg-accent/60 p-3 text-xs text-secondary-foreground">
            <h4 className="text-xs font-semibold text-foreground">
              冻结内容差异
            </h4>
            <p className="mt-1">
              {activationChanges(comparison.current, comparison.target)
                .map((change) => `· ${change}`)
                .join(" ") || "内容及完整主题一致，仅切换精确构建制品"}
            </p>
            <p className="mt-2 text-warning-surface-foreground">
              新增告警：
              {comparison.targetBuild.warnings
                .filter((w) => !comparison.currentBuild?.warnings.includes(w))
                .map((w) => ACTIVATION_WARNINGS[w] ?? w)
                .join("、") || "无"}
              ；已消除告警：
              {comparison.currentBuild?.warnings
                .filter((w) => !comparison.targetBuild.warnings.includes(w))
                .map((w) => ACTIVATION_WARNINGS[w] ?? w)
                .join("、") || "无"}
            </p>
          </div>
          <Button
            type="button"
            disabled={
              busy ||
              disabled ||
              comparison.currentBuild?.buildId === build.buildId
            }
            title={disabled ? "仅项目管理员或站点负责人可激活" : undefined}
            onClick={() => setConfirm(true)}
          >
            <ConsoleIcon name="bolt" size={15} />
            激活此候选
          </Button>
        </>
      ) : !loading && !success ? (
        <p className="text-sm text-muted-foreground">
          加载比较后核对差异，再确认激活。
        </p>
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
            size="md"
            showCloseButton={!busy}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle>确认激活 Publication</DialogTitle>
              <DialogDescription>
                此操作切换完整不可变制品；若权限或线上基线已变化，将拒绝本次确认。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5 text-secondary-foreground">
                  <span>当前：</span>
                  {comparison.current ? (
                    <CopyableId
                      value={comparison.current.publicationId}
                      label="当前线上快照 ID"
                      prefix={formatSnapshotPrefix(
                        comparison.current.snapshotNo,
                      )}
                    />
                  ) : (
                    <span>无</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                  <span>目标：</span>
                  <CopyableId
                    value={comparison.target.publicationId}
                    label="目标快照 ID"
                    prefix={formatSnapshotPrefix(comparison.target.snapshotNo)}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-secondary-foreground">
                  <span>精确构建：</span>
                  <CopyableId
                    value={comparison.targetBuild.buildId}
                    label="目标构建 ID"
                    prefix={formatBuildPrefix(comparison.targetBuild.buildNo)}
                  />
                </div>
              </div>
              {comparison.targetBuild.warnings.length ? (
                <div
                  role="status"
                  className="rounded-xl border border-warning-border bg-warning-surface p-3 text-[13px] text-warning-surface-foreground"
                >
                  本候选含告警，请确认已核对隐藏、回退、归档来源和导航排除。
                </div>
              ) : null}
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
                disabled={busy}
                onClick={() => void activate()}
              >
                {busy ? "激活中…" : "确认激活"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
