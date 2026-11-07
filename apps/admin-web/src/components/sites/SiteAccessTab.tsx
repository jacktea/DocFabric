import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteAudienceCoverage,
  type SiteAudienceRisk,
  type SiteService,
} from "../../services/siteService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import {
  ACCESS_POLICY_MODES,
  audienceLabel,
  coverageFromFlagged,
  exposureIdentity,
  exposureKey,
  formatConfirmedAt,
  riskState,
} from "./siteAccess.ts";

const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed";

function ExposureTable({
  risk,
  caption,
}: {
  risk: SiteAudienceRisk;
  caption: string;
}) {
  return (
    <table className="mt-3 w-full max-w-xl text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-slate-200 text-xs text-slate-400">
          <th className="py-2 pr-3">内容标题</th>
          <th className="py-2 pr-3">受众分类</th>
          <th className="py-2">内容标识</th>
        </tr>
      </thead>
      <tbody>
        {risk.flagged.map((entry) => (
          <tr
            key={`${exposureKey(entry)}/${entry.audience}`}
            className="border-b border-slate-100"
          >
            <td className="py-2 pr-3 font-medium text-slate-700">
              {entry.title}
            </td>
            <td className="py-2 pr-3">
              <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                {audienceLabel(entry.audience)}
              </span>
            </td>
            <td className="py-2 text-xs text-slate-400 break-all">
              {exposureIdentity(entry)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Site access & authentication (P3-T011). Display-only access policy plus the
 * administrator Audience risk confirmation. The frozen rule separates
 * classification labels from site authentication: no Audience value implies a
 * login requirement, and the confirmation never publishes or activates. */
export function SiteAccessTab({ site }: { site: Tagged<Site> }) {
  const { connection } = useCoreConnection();
  const client: SiteService = useMemo(
    () => new HttpSiteService(coreBaseUrl(connection), coreHeaders(connection)),
    [connection],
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
  const heading = useRef<HTMLHeadingElement>(null);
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
    heading.current?.focus();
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
  if (loading) return <ViewSkeleton label="正在加载访问与鉴权…" />;
  if (status === 403)
    return (
      <ViewErrorState
        title="无权查看访问与鉴权"
        error={viewErrorFrom(error ?? new Error("无权"))}
        onRetry={() => void load()}
      />
    );
  if (!risk || !state)
    return (
      <ViewErrorState
        title="无法加载访问与鉴权"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        onRetry={() => void load()}
      />
    );
  const requestFailed = status !== undefined && status !== 403;
  return (
    <div className="space-y-5">
      <div className="rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
        受众（Audience）只是内容源的分类过滤元数据，不是读者鉴权 ACL：Customer
        分类在公开站点中并不强制读者登录。站点访问策略与 Audience
        分别检查；本页的确认只针对匿名可读分类范围，不改变内容权限。
      </div>
      {message && (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {message}
        </p>
      )}
      {requestFailed && (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700"
        >
          {status === 409
            ? "项目或站点已归档，写入已冻结；读取仍可用。"
            : (error as Error).message}
        </p>
      )}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold text-slate-800 outline-none"
        >
          站点访问策略
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          修改后保存至草稿，不影响当前线上运行。运行时鉴权策略属 Phase
          7，本页仅展示草稿访问模式。
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {ACCESS_POLICY_MODES.map((mode) => {
            const active =
              mode.key === risk.accessMode ||
              (mode.key === "restricted" && risk.accessMode === "restricted");
            return (
              <div
                key={mode.key}
                className={`rounded-xl border p-4 ${
                  active
                    ? "border-brand-500 ring-1 ring-brand-200"
                    : "border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-800">
                    {mode.label}
                  </h3>
                  {active && (
                    <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">
                      当前启用
                    </span>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-500">{mode.note}</p>
                <p className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-400">
                  登录要求：{mode.requirement}
                </p>
              </div>
            );
          })}
        </div>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-800">
            受众分类与站点公开策略确认
          </h2>
          {!administrator && (
            <span className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-500">
              公开风险确认仅限项目管理员；站点负责人身份不能替代此确认。
            </span>
          )}
        </div>
        {state.kind === "restricted" && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-600"
          >
            当前草稿访问模式为受限，不声明匿名可读范围；受限站点的访问策略契约属
            Phase 7，公开风险确认在此模式下不适用。
          </p>
        )}
        {state.kind === "no-exposure" && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
          >
            当前公开范围内未包含非 Public 受众内容；发布无需风险确认。
          </p>
        )}
        {state.kind === "unconfirmed" && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
            <h3 className="text-sm font-semibold text-amber-900">
              待确认的匿名可读范围
            </h3>
            <p className="mt-1 text-xs text-amber-800">
              以下内容来源包含非 Public
              受众分类。按照当前站点公开访问规则，这些分类的已批准内容将被匿名读者直接阅读。请确认符合本站点的公开范围。
            </p>
            <ExposureTable risk={risk} caption="待确认的匿名可读内容" />
            <p className="mt-2 text-xs text-amber-700">
              未确认前，发布快照与预览将被 422 拒绝；该防线不能被跳过。
            </p>
            {administrator && (
              <button
                className={`${primaryClass} mt-3`}
                disabled={busy}
                onClick={() => {
                  setAcknowledged(false);
                  setDialogOpen(true);
                }}
              >
                确认公开风险
              </button>
            )}
          </div>
        )}
        {state.kind === "stale" && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-4">
            <h3 className="text-sm font-semibold text-rose-900">
              受众范围已变化，原确认不再适用
            </h3>
            <p className="mt-1 text-xs text-rose-800">
              以下新出现的匿名可读内容未被原确认覆盖；发布会被 422
              拒绝，需项目管理员重新确认。
            </p>
            <table className="mt-3 w-full max-w-xl text-left text-sm">
              <caption className="sr-only">未覆盖的新增匿名可读内容</caption>
              <thead>
                <tr className="border-b border-rose-200 text-xs text-rose-400">
                  <th className="py-2 pr-3">内容标题</th>
                  <th className="py-2 pr-3">受众分类</th>
                  <th className="py-2">内容标识</th>
                </tr>
              </thead>
              <tbody>
                {state.uncovered.map((entry) => (
                  <tr
                    key={`${exposureKey(entry)}/${entry.audience}`}
                    className="border-b border-rose-100"
                  >
                    <td className="py-2 pr-3 font-medium text-slate-700">
                      {entry.title}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="rounded bg-rose-100 px-2 py-0.5 text-xs text-rose-800">
                        {audienceLabel(entry.audience)}
                      </span>
                    </td>
                    <td className="py-2 text-xs text-slate-400 break-all">
                      {exposureIdentity(entry)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {administrator && (
              <button
                className={`${primaryClass} mt-3`}
                disabled={busy}
                onClick={() => {
                  setAcknowledged(false);
                  setDialogOpen(true);
                }}
              >
                重新确认公开风险
              </button>
            )}
          </div>
        )}
        {state.kind === "confirmed" && risk.confirmation && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
            <h3 className="text-sm font-semibold text-emerald-900">
              已确认当前匿名可读范围
            </h3>
            <p className="mt-1 text-xs text-emerald-800">
              确认人 {risk.confirmation.confirmedByUserId} ·{" "}
              {formatConfirmedAt(risk.confirmation.confirmedAt)}
            </p>
            <ul className="mt-2 space-y-1 text-xs text-emerald-900">
              {risk.confirmation.covered.map((pair) => (
                <li
                  key={`${exposureKey(pair)}/${pair.audience}`}
                  className="break-all"
                >
                  {exposureIdentity(pair)} · {audienceLabel(pair.audience)}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-emerald-700">
              来源、语言、版本或内容分类扩大后，此确认自动不足并需重新确认。
            </p>
          </div>
        )}
      </section>
      {dialogOpen && risk.flagged.length > 0 && (
        <OverlayDialog
          label="确认公开访问风险"
          onClose={() => {
            if (!busy) setDialogOpen(false);
          }}
        >
          <div className="p-6">
            <h2 className="text-lg font-semibold text-slate-800">
              确认公开访问风险
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              你即将确认：本公开站点当前固定发布的以下非 Public
              分类内容可被匿名读者直接阅读。
            </p>
            <ul className="mt-3 max-h-48 space-y-1 overflow-auto rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
              {risk.flagged.map((entry) => (
                <li
                  key={`${exposureKey(entry)}/${entry.audience}`}
                  className="break-all"
                >
                  {entry.title} · {audienceLabel(entry.audience)}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-slate-500">
              确认按当前精确范围存储：范围扩大后需重新确认；确认不会被静默放宽。
            </p>
            <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-1"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
              />
              <span>
                我已理解这些内容将对匿名访客可见，并确认其符合本站点公开范围。
              </span>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                className={buttonClass}
                disabled={busy}
                onClick={() => setDialogOpen(false)}
              >
                取消
              </button>
              <button
                className={primaryClass}
                disabled={busy || !acknowledged}
                onClick={() => void confirm()}
              >
                {busy ? "正在确认…" : "确认公开风险"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}
    </div>
  );
}
