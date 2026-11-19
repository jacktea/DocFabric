import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteAudienceCoverage,
  type SiteAudienceRisk,
  type SiteService,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Alert,
  AlertDescription,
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
  RadioGroup,
  RadioGroupItem,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  AsyncState,
  CopyableId,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import {
  ACCESS_POLICY_MODES,
  audienceLabel,
  coverageFromFlagged,
  exposureKey,
  formatConfirmedAt,
  riskState,
} from "./siteAccess.ts";

function ExposureTable({
  risk,
  caption,
}: {
  risk: SiteAudienceRisk;
  caption: string;
}) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="mt-3 max-w-xl overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
    >
      <table className="w-full min-w-[420px] text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th className="py-2 pr-3">内容标题</th>
            <th className="py-2 pr-3">受众分类</th>
            <th className="py-2">内容标识</th>
          </tr>
        </thead>
        <tbody>
          {risk.flagged.map((entry) => (
            <tr
              key={`${exposureKey(entry)}/${entry.audience}`}
              className="border-b border-border"
            >
              <td className="py-2 pr-3 font-medium text-secondary-foreground">
                {entry.title}
              </td>
              <td className="py-2 pr-3">
                <StatusBadge tone="warning">
                  {audienceLabel(entry.audience)}
                </StatusBadge>
              </td>
              <td className="py-2 text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <StatusBadge tone="neutral">
                    {entry.faqId ? "FAQ" : "文档"}
                  </StatusBadge>
                  <CopyableId
                    value={entry.documentId ?? entry.faqId ?? ""}
                    label={entry.faqId ? "FAQ ID" : "文档 ID"}
                    truncate={{ head: 8, tail: 4 }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Reusable inline Audience risk block embedded inside snapshot generation
 * and preview confirmation dialogs so administrators can review and attest
 * non-Public exposures in-place without jumping between tabs.
 */
export function InlineAudienceRiskBlock({
  risk,
  loading,
  error,
  administrator,
  acknowledged,
  disabled,
  ackId = "inline-audience-risk-ack",
  onAcknowledgeChange,
  onRetry,
  onOpenAccessTab,
}: {
  risk: SiteAudienceRisk | null;
  loading: boolean;
  error: string | null;
  administrator: boolean;
  acknowledged: boolean;
  disabled?: boolean;
  ackId?: string;
  onAcknowledgeChange: (checked: boolean) => void;
  onRetry?: () => void;
  onOpenAccessTab?: () => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
        <ConsoleIcon name="hourglass" size={14} className="shrink-0" />
        <span>正在检查公开站点的受众暴露范围…</span>
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant="warning">
        <ConsoleIcon name="warning" size={16} />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>暂时无法检查公开风险范围：{error}</span>
          {onRetry && (
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              重新检查
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  if (!risk) return null;

  const state = riskState(risk);
  if (state.kind === "restricted" || state.kind === "no-exposure") {
    return null;
  }

  if (state.kind === "confirmed") {
    return (
      <div
        role="status"
        className="flex items-center gap-2 rounded-xl border border-success-border bg-success-surface px-3.5 py-2.5 text-xs text-success-surface-foreground"
      >
        <ConsoleIcon name="check_circle" size={15} className="shrink-0" />
        <span>已确认当前公开受众范围，可直接继续。</span>
      </div>
    );
  }

  const entriesToReview =
    state.kind === "stale" ? state.uncovered : risk.flagged;

  return (
    <div className="space-y-3 rounded-xl border border-warning-border bg-warning-surface p-3.5 text-warning-surface-foreground">
      <div className="flex items-start gap-2">
        <ConsoleIcon name="warning" size={16} className="mt-0.5 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold">
            {state.kind === "stale"
              ? "新增以下非 Public 内容，需重新确认公开风险"
              : "当前公开站点包含以下非 Public 受众内容"}
          </p>
          <p className="text-xs leading-relaxed opacity-90">
            受众标签仅作内容分类，不会自动开启登录限制。若继续在公开站点中发布，匿名访客将可直接阅读这些内容。
          </p>
        </div>
      </div>

      <ul
        role="region"
        aria-label="待确认的非 Public 公开内容"
        tabIndex={0}
        className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-warning-border/60 bg-surface/80 p-2.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
      >
        {entriesToReview.map((entry) => (
          <li
            key={`${exposureKey(entry)}/${entry.audience}`}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <StatusBadge tone="neutral" className="px-1.5 py-0 text-[10px]">
                {entry.faqId ? "FAQ" : "文档"}
              </StatusBadge>
              <span className="truncate font-medium">{entry.title}</span>
            </div>
            <StatusBadge tone="warning" className="shrink-0 text-[11px]">
              {audienceLabel(entry.audience)}
            </StatusBadge>
          </li>
        ))}
      </ul>

      {administrator ? (
        <Label
          htmlFor={ackId}
          className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-warning-surface-foreground"
        >
          <Checkbox
            id={ackId}
            className="mt-0.5 border-warning-border bg-surface"
            checked={acknowledged}
            disabled={disabled}
            onCheckedChange={(checked) => onAcknowledgeChange(checked === true)}
          />
          <span>
            我已理解上述内容将对匿名访客可见，并确认其符合本站点公开范围。
          </span>
        </Label>
      ) : (
        <div className="space-y-2 rounded-lg border border-warning-border/60 bg-surface/70 p-2.5 text-xs text-foreground">
          <p>
            需要<strong>项目管理员</strong>
            确认上述公开风险后才能生成快照或预览（也可前往「访问与鉴权」将站点改为受限访问）。
          </p>
          {onOpenAccessTab && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onOpenAccessTab}
            >
              前往「访问与鉴权」
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Site access & authentication (P3-T011 + P7-T004/T007).
 * Unified entry point for switching site draft access mode (`public` vs
 * `restricted`) and managing administrator Audience risk attestations.
 */
export function SiteAccessTab({
  site,
  canEdit,
  frozen = false,
  onSiteUpdated,
}: {
  site: Tagged<Site>;
  canEdit?: boolean;
  frozen?: boolean;
  onSiteUpdated?: (updated: Tagged<Site>) => void;
}) {
  const client: SiteService = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
  );
  const administrator = site.value.authorization.role === "administrator";
  const isArchived = frozen || site.value.lifecycle === "archived";
  const allowEditMode =
    !isArchived &&
    (canEdit ??
      (administrator ||
        site.value.ownerUserId === site.value.authorization.principalId));

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [savingMode, setSavingMode] = useState(false);
  const [modeError, setModeError] = useState<Error | null>(null);
  const [pendingMode, setPendingMode] = useState<"public" | "restricted">(
    site.value.draft.accessMode,
  );
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [risk, setRisk] = useState<SiteAudienceRisk | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    setPendingMode(site.value.draft.accessMode);
  }, [site.value.siteId, site.value.draft.accessMode]);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await client.audienceRisk(site.value.siteId);
      if (n !== seq.current) return;
      setRisk(result.value);
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, site.value.siteId]);

  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);

  const modeDirty = pendingMode !== site.value.draft.accessMode;
  const modeConflict =
    (modeError as (Error & { status?: number }) | null)?.status === 412;

  const saveAccessMode = async () => {
    if (!allowEditMode || savingMode || !modeDirty) return;
    setSavingMode(true);
    setModeError(null);
    setMessage("");
    try {
      const updated = await client.save(
        site.value.siteId,
        { ...site.value.draft, accessMode: pendingMode },
        site.etag,
      );
      onSiteUpdated?.(updated);
      setPendingMode(updated.value.draft.accessMode);
      setMessage(
        `访问模式已保存为「${pendingMode === "public" ? "公开访问" : "受限访问"}」（草稿）；当前线上 Publication 保持不变。`,
      );
      await load();
    } catch (e) {
      setModeError(e instanceof Error ? e : new Error("保存访问模式失败"));
    } finally {
      setSavingMode(false);
    }
  };

  const reloadLatestSite = async () => {
    setSavingMode(true);
    setModeError(null);
    try {
      const latest = await client.get(site.value.siteId);
      onSiteUpdated?.(latest);
      setPendingMode(latest.value.draft.accessMode);
      await load();
    } catch (e) {
      setModeError(e instanceof Error ? e : new Error("重新加载失败"));
    } finally {
      setSavingMode(false);
    }
  };

  const status = (error as (Error & { status?: number }) | null)?.status;
  const state = risk ? riskState(risk) : null;

  const confirm = () =>
    (async () => {
      if (!risk) return;
      setBusy(true);
      setError(null);
      try {
        const covered: SiteAudienceCoverage[] = coverageFromFlagged(
          risk.flagged,
        );
        await client.confirmAudienceRisk(
          site.value.siteId,
          covered,
          `access-confirm-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
        );
        setDialogOpen(false);
        setAcknowledged(false);
        setMessage(
          "公开风险确认已记录。该确认只允许后续预览与生成快照，不会自动发布或激活；范围扩大后需重新确认。",
        );
        await load();
      } catch (e) {
        setDialogOpen(false);
        setAcknowledged(false);
        setError(e instanceof Error ? e : new Error("确认失败"));
      } finally {
        setBusy(false);
      }
    })();

  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载访问与鉴权…"
      />
    );
  if (status === 403)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看访问与鉴权"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  if (!risk || !state)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法加载访问与鉴权"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );

  const requestFailed = status !== undefined && status !== 403;
  return (
    <div className="space-y-5">
      {message && (
        <div
          role="status"
          className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
        >
          {message}
        </div>
      )}
      {requestFailed && (
        <div
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
        >
          {status === 409
            ? "项目或站点已归档，写入已冻结；读取仍可用。"
            : (error as Error).message}
        </div>
      )}

      <Section
        title="站点访问策略"
        description="选择本站点面向读者的访问方式。修改后仅保存到站点草稿，需在「发布」中生成并激活新快照后对线上访客生效。"
        actions={
          <StatusBadge
            tone={site.value.draft.accessMode === "public" ? "info" : "warning"}
          >
            当前草稿：
            {site.value.draft.accessMode === "public" ? "公开访问" : "受限访问"}
          </StatusBadge>
        }
      >
        <div className="space-y-4">
          {modeError && (
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>
                  {modeConflict
                    ? "站点草稿已被他人并发修改，请重新加载后再保存。"
                    : modeError.message}
                </span>
                {modeConflict && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={savingMode}
                    onClick={() => void reloadLatestSite()}
                  >
                    重新加载最新配置
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          <RadioGroup
            value={pendingMode}
            onValueChange={(val) => {
              if (allowEditMode && !savingMode) {
                setPendingMode(val as "public" | "restricted");
                setModeError(null);
              }
            }}
            aria-label="选择站点访问模式"
            className="grid gap-3 sm:grid-cols-2"
          >
            {ACCESS_POLICY_MODES.map((mode) => {
              const selected = pendingMode === mode.key;
              const savedActive = site.value.draft.accessMode === mode.key;
              const inputId = `site-access-policy-${mode.key}`;
              return (
                <Label
                  key={mode.key}
                  htmlFor={inputId}
                  className={cn(
                    "flex flex-col items-stretch gap-0 rounded-xl border p-4 font-normal transition-colors",
                    allowEditMode && !savingMode
                      ? "cursor-pointer hover:border-primary/40"
                      : "cursor-not-allowed opacity-75",
                    selected
                      ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                      : "border-border bg-surface",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <RadioGroupItem
                        id={inputId}
                        value={mode.key}
                        disabled={!allowEditMode || savingMode}
                      />
                      <span className="text-sm font-semibold text-foreground">
                        {mode.label}
                      </span>
                      <StatusBadge
                        tone={mode.key === "public" ? "info" : "warning"}
                        variant="outline"
                        className="px-2 py-0 text-[11px]"
                      >
                        {mode.badge}
                      </StatusBadge>
                    </div>
                    {savedActive && (
                      <StatusBadge tone="accent">当前已保存</StatusBadge>
                    )}
                  </div>
                  <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                    {mode.note}
                  </p>
                  <p className="mt-3 border-t border-border pt-2 text-xs text-muted-foreground">
                    适用场景：{mode.requirement}
                  </p>
                </Label>
              );
            })}
          </RadioGroup>

          {!allowEditMode ? (
            <p className="text-xs text-muted-foreground">
              {isArchived
                ? "项目或站点已归档，访问策略已冻结为只读。"
                : "仅项目管理员或站点负责人可修改访问策略。"}
            </p>
          ) : modeDirty ? (
            <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-primary/25 bg-accent/30 px-4 py-3">
              <Button
                type="button"
                size="sm"
                loading={savingMode}
                loadingText="保存中…"
                disabled={savingMode}
                onClick={() => void saveAccessMode()}
              >
                保存访问模式
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingMode}
                onClick={() => {
                  setPendingMode(site.value.draft.accessMode);
                  setModeError(null);
                }}
              >
                取消更改
              </Button>
              <span className="text-xs text-muted-foreground">
                保存至草稿，不影响当前线上运行；需在「发布」生成并激活新快照后生效。
              </span>
            </div>
          ) : null}
        </div>
      </Section>

      <Section
        title="受众分类与站点公开策略确认"
        description="受众（Audience）只是内容源的分类过滤元数据，不是读者鉴权 ACL：即使文档标为 Customer 或 Internal，在公开站点中也不会强制登录。你也可以直接在「发布」生成快照或「预览与解析」弹窗中一键完成确认，无需跨页操作。"
        actions={
          !administrator ? (
            <StatusBadge tone="neutral">
              公开风险确认仅限项目管理员；站点负责人身份不能替代此确认。
            </StatusBadge>
          ) : undefined
        }
      >
        {state.kind === "restricted" && (
          <p
            role="status"
            className="rounded-xl bg-muted p-3 text-sm text-muted-foreground"
          >
            当前站点草稿为受限访问模式：仅已登录且具备本项目权限的组织成员可阅读，不存在匿名公开风险，无需受众风险确认。
          </p>
        )}
        {state.kind === "no-exposure" && (
          <p
            role="status"
            className="rounded-xl border border-success-border bg-success-surface p-3 text-sm text-success-surface-foreground"
          >
            当前公开范围内未包含非 Public 受众内容；发布无需风险确认。
          </p>
        )}
        {state.kind === "unconfirmed" && (
          <div className="rounded-xl border border-warning-border bg-warning-surface p-4">
            <h3 className="text-sm font-semibold text-warning-surface-foreground">
              待确认的匿名可读范围
            </h3>
            <p className="mt-1 text-xs text-warning-surface-foreground">
              以下内容来源包含非 Public
              受众分类。按照当前站点公开访问规则，这些分类的已批准内容将被匿名读者直接阅读。请确认符合本站点的公开范围；如不希望匿名公开，可将上方访问模式切换为「受限访问」。
            </p>
            <ExposureTable risk={risk} caption="待确认的匿名可读内容" />
            <p className="mt-2 text-xs text-warning-surface-foreground">
              未确认前，发布快照与预览将被拦截；该防线不能被跳过（也可在生成快照或预览弹窗内直接确认）。
            </p>
            {administrator && (
              <Button
                type="button"
                size="sm"
                className="mt-3"
                disabled={busy}
                onClick={() => {
                  setAcknowledged(false);
                  setDialogOpen(true);
                }}
              >
                确认公开风险
              </Button>
            )}
          </div>
        )}
        {state.kind === "stale" && (
          <div className="rounded-xl border border-destructive-border bg-destructive-surface p-4">
            <h3 className="text-sm font-semibold text-destructive-surface-foreground">
              受众范围已变化，原确认不再适用
            </h3>
            <p className="mt-1 text-xs text-destructive-surface-foreground">
              以下新出现的匿名可读内容未被原确认覆盖；需项目管理员重新确认后才可继续预览或生成快照。
            </p>
            <div
              role="region"
              aria-label="未覆盖的新增匿名可读内容"
              tabIndex={0}
              className="mt-3 max-w-xl overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
            >
              <table className="w-full min-w-[420px] text-left text-sm">
                <caption className="sr-only">未覆盖的新增匿名可读内容</caption>
                <thead>
                  <tr className="border-b border-destructive-border text-xs text-destructive-surface-foreground">
                    <th className="py-2 pr-3">内容标题</th>
                    <th className="py-2 pr-3">受众分类</th>
                    <th className="py-2">内容标识</th>
                  </tr>
                </thead>
                <tbody>
                  {state.uncovered.map((entry) => (
                    <tr
                      key={`${exposureKey(entry)}/${entry.audience}`}
                      className="border-b border-destructive-border"
                    >
                      <td className="py-2 pr-3 font-medium text-secondary-foreground">
                        {entry.title}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge tone="danger">
                          {audienceLabel(entry.audience)}
                        </StatusBadge>
                      </td>
                      <td className="py-2 text-xs text-muted-foreground">
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone="neutral">
                            {entry.faqId ? "FAQ" : "文档"}
                          </StatusBadge>
                          <CopyableId
                            value={entry.documentId ?? entry.faqId ?? ""}
                            label={entry.faqId ? "FAQ ID" : "文档 ID"}
                            truncate={{ head: 8, tail: 4 }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {administrator && (
              <Button
                type="button"
                size="sm"
                className="mt-3"
                disabled={busy}
                onClick={() => {
                  setAcknowledged(false);
                  setDialogOpen(true);
                }}
              >
                重新确认公开风险
              </Button>
            )}
          </div>
        )}
        {state.kind === "confirmed" && risk.confirmation && (
          <div className="rounded-xl border border-success-border bg-success-surface p-4">
            <h3 className="text-sm font-semibold text-success-surface-foreground">
              已确认当前匿名可读范围
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-success-surface-foreground">
              <span>
                确认人{" "}
                <span className="font-medium">
                  {risk.confirmation.confirmedByDisplayName ?? "已移除成员"}
                </span>
              </span>
              <CopyableId
                value={risk.confirmation.confirmedByUserId}
                label="确认人 ID"
                truncate={{ head: 8, tail: 4 }}
              />
              <span>· {formatConfirmedAt(risk.confirmation.confirmedAt)}</span>
            </div>
            <ul className="mt-2 space-y-1 text-xs text-success-surface-foreground">
              {risk.confirmation.covered.map((pair) => {
                const matched = risk.flagged.find(
                  (f) => exposureKey(f) === exposureKey(pair),
                );
                const entityId = pair.documentId ?? pair.faqId ?? "";
                return (
                  <li
                    key={`${exposureKey(pair)}/${pair.audience}`}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <span className="font-medium">
                      {matched?.title ?? (pair.faqId ? "FAQ 内容" : "文档内容")}
                    </span>
                    <CopyableId
                      value={entityId}
                      label={pair.faqId ? "FAQ ID" : "文档 ID"}
                      truncate={{ head: 8, tail: 4 }}
                    />
                    <span>· {audienceLabel(pair.audience)}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-success-surface-foreground">
              来源、语言、版本或内容分类扩大后，此确认自动不足并需重新确认。
            </p>
          </div>
        )}
      </Section>

      {dialogOpen && risk.flagged.length > 0 && (
        <Dialog
          open={dialogOpen}
          onOpenChange={(open) => {
            if (!busy) setDialogOpen(open);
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
              <DialogTitle>确认公开访问风险</DialogTitle>
              <DialogDescription>
                你即将确认：本公开站点当前固定发布的以下非 Public
                分类内容可被匿名读者直接阅读。确认按当前精确范围存储：范围扩大后需重新确认；确认不会被静默放宽。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ul
                role="region"
                aria-label="待确认的公开内容"
                tabIndex={0}
                className="max-h-48 space-y-1 overflow-auto rounded-xl bg-muted p-3 text-[13px] text-secondary-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
              >
                {risk.flagged.map((entry) => (
                  <li
                    key={`${exposureKey(entry)}/${entry.audience}`}
                    className="break-all"
                  >
                    {entry.title} · {audienceLabel(entry.audience)}
                  </li>
                ))}
              </ul>
              <Label
                htmlFor="audience-risk-ack"
                className="flex items-start gap-2 text-[13px] text-secondary-foreground leading-relaxed"
              >
                <Checkbox
                  id="audience-risk-ack"
                  className="mt-1"
                  checked={acknowledged}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    setAcknowledged(checked === true)
                  }
                />
                <span>
                  我已理解这些内容将对匿名访客可见，并确认其符合本站点公开范围。
                </span>
              </Label>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={busy || !acknowledged}
                onClick={() => void confirm()}
              >
                {busy ? "正在确认…" : "确认公开风险"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
