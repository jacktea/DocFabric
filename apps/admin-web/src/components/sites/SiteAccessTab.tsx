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
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
} from "@docfabric/ui";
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

/** Site access & authentication (P3-T011). Display-only access policy plus the
 * administrator Audience risk confirmation. The frozen rule separates
 * classification labels from site authentication: no Audience value implies a
 * login requirement, and the confirmation never publishes or activates. */
export function SiteAccessTab({ site }: { site: Tagged<Site> }) {
  const client: SiteService = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
  );
  const administrator = site.value.authorization.role === "administrator";
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [risk, setRisk] = useState<SiteAudienceRisk | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const seq = useRef(0);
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
          "公开风险确认已记录。该确认只放宽 422 防线，不构建、不发布、不激活；范围扩大后需重新确认。",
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
        description="受众（Audience）只是内容源的分类过滤元数据，不是读者鉴权 ACL：Customer 分类在公开站点中并不强制读者登录。站点访问策略与 Audience 分别检查；本页的确认只针对匿名可读分类范围，不改变内容权限。修改后保存至草稿，不影响当前线上运行。"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {ACCESS_POLICY_MODES.map((mode) => {
            const active =
              mode.key === risk.accessMode ||
              (mode.key === "restricted" && risk.accessMode === "restricted");
            return (
              <div
                key={mode.key}
                className={`rounded-xl border p-4 ${
                  active
                    ? "border-primary/35 bg-accent/40 ring-1 ring-primary/25"
                    : "border-border"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    {mode.label}
                  </h3>
                  {active && <StatusBadge tone="accent">当前启用</StatusBadge>}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {mode.note}
                </p>
                <p className="mt-3 border-t border-border pt-2 text-xs text-muted-foreground">
                  登录要求：{mode.requirement}
                </p>
              </div>
            );
          })}
        </div>
      </Section>
      <Section
        title="受众分类与站点公开策略确认"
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
            当前草稿访问模式为受限，不声明匿名可读范围；受限站点的访问策略契约属
            Phase 7，公开风险确认在此模式下不适用。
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
              受众分类。按照当前站点公开访问规则，这些分类的已批准内容将被匿名读者直接阅读。请确认符合本站点的公开范围。
            </p>
            <ExposureTable risk={risk} caption="待确认的匿名可读内容" />
            <p className="mt-2 text-xs text-warning-surface-foreground">
              未确认前，发布快照与预览将被 422 拒绝；该防线不能被跳过。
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
              以下新出现的匿名可读内容未被原确认覆盖；发布会被 422
              拒绝，需项目管理员重新确认。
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
