import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteService,
  type SiteThemeResolution,
  type ThemeTokenOverrides,
} from "../../services/siteService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  THEME_HEX_PATTERN,
  THEME_TOKEN_KEYS,
  THEME_TOKEN_LABELS,
  effectiveThemeTokens,
  emptyOverrides,
  overriddenCount,
  overridesEqual,
  presetThemeTokens,
  themeContrastReport,
  themeContrastSummary,
  themePresetLabel,
  type ThemeTokenKey,
} from "./siteTheme.ts";

const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed";
const fieldClass =
  "rounded-lg border border-slate-300 px-2 py-1.5 text-sm disabled:opacity-50";

const levelText: Record<string, string> = {
  ok: "良好",
  warn: "偏弱",
  fail: "不足",
};

/** Draft presentation theme (P3-T004): closed color-token overrides with
 * preset defaults, advisory contrast hints and fixed-width desktop/mobile
 * previews. Saving never touches the current Publication; the unpublished
 * diff uses the immutable full active theme exposed by resolution-v2. */
export function SiteThemeTab({ site }: { site: Tagged<Site> }) {
  const { connection } = useCoreConnection();
  const client: SiteService = useMemo(
    () => new HttpSiteService(coreBaseUrl(connection), coreHeaders(connection)),
    [connection],
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState<ThemeTokenOverrides | null>(null);
  const [draft, setDraft] = useState<ThemeTokenOverrides | null>(null);
  const [etag, setEtag] = useState("");
  const [resolution, setResolution] = useState<SiteThemeResolution | null>(
    null,
  );
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [theme, preview] = await Promise.all([
        client.theme(site.value.siteId),
        client.themeResolution(site.value.siteId),
      ]);
      if (n !== seq.current) return;
      setSaved(theme.value.overrides);
      setDraft(theme.value.overrides);
      setEtag(theme.etag);
      setResolution(preview.value);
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
  const dirty = useMemo(
    () => saved !== null && draft !== null && !overridesEqual(draft, saved),
    [draft, saved],
  );
  const localTokens = useMemo(
    () => effectiveThemeTokens(draft ?? emptyOverrides()),
    [draft],
  );
  const localContrast = useMemo(
    () => themeContrastReport(localTokens),
    [localTokens],
  );
  const summary = themeContrastSummary(localContrast);
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const status = (error as (Error & { status?: number }) | null)?.status;
  if (loading) return <ViewSkeleton label="正在加载主题配置…" />;
  if (status === 403)
    return (
      <ViewErrorState
        title="无权查看主题配置"
        error={viewErrorFrom(error ?? new Error("无权"))}
        onRetry={() => void load()}
      />
    );
  if (!saved || !draft || !resolution)
    return (
      <ViewErrorState
        title="无法加载主题配置"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        onRetry={() => void load()}
      />
    );
  const activeTokens = resolution.activeTokens;
  const unpublished = activeTokens
    ? THEME_TOKEN_KEYS.filter((k) => localTokens[k] !== activeTokens[k])
    : [];
  const save = () =>
    (async () => {
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        const result = await client.replaceTheme(
          site.value.siteId,
          draft,
          etag,
        );
        const preview = await client.themeResolution(site.value.siteId);
        setEtag(result.etag);
        setSaved(result.value.overrides);
        setDraft(result.value.overrides);
        setResolution(preview.value);
        setMessage("主题已保存到站点草稿；当前 Publication 保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();
  const patch = (key: ThemeTokenKey, value: string | null) =>
    setDraft((current) =>
      current === null ? current : { ...current, [key]: value },
    );
  const tokens = presetThemeTokens();
  return (
    <div className="space-y-5">
      <div className="rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
        主题属于站点草稿，保存不会改变当前
        Publication；生成快照并构建后，可在发布页比较并激活。令牌为封闭集合，不支持自定义
        CSS/JS 或主题上传。
      </div>
      {message && (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {message}
        </p>
      )}
      {error && !conflict && (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700"
        >
          {(error as Error & { status?: number }).status === 409
            ? "项目或站点已归档，主题配置已冻结；读取仍可用。"
            : (error as Error).message}
        </p>
      )}
      {conflict && (
        <div
          role="alert"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
        >
          服务器上的主题草稿已变化，本地输入已保留。请先重新加载核对，再保存。
          <button
            className={`${buttonClass} ml-3`}
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </button>
        </div>
      )}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2
              ref={heading}
              tabIndex={-1}
              className="text-lg font-semibold text-slate-800 outline-none"
            >
              主题
            </h2>
            <span className="rounded-full bg-sky-100 px-3 py-1 text-xs text-sky-800">
              草稿预览
            </span>
            <span className="rounded-lg bg-slate-50 px-3 py-1 text-xs text-slate-600">
              预设：{themePresetLabel(resolution.preset.key)}
              {resolution.preset.recognized ? "" : "（未识别，按冻结基线呈现）"}
            </span>
            <span className="rounded-lg bg-slate-50 px-3 py-1 text-xs text-slate-600">
              已自定义 {overriddenCount(draft)} / {THEME_TOKEN_KEYS.length} 项
            </span>
          </div>
          <div className="flex gap-2">
            <button
              className={buttonClass}
              disabled={busy || overriddenCount(draft) === 0}
              onClick={() => setDraft(emptyOverrides())}
            >
              恢复预设默认
            </button>
            <button
              className={primaryClass}
              disabled={busy || (!dirty && etag !== "")}
              onClick={() => void save()}
            >
              保存主题草稿
            </button>
          </div>
        </div>
        {!resolution.preset.recognized && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800"
          >
            站点草稿的主题预设 “{resolution.preset.key}
            ”不在预设目录中，本页按冻结基线呈现有效令牌；可在「设置」页改选已识别预设。
          </p>
        )}
        <div className="mt-4 grid gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-700">
              颜色令牌（核心与高级）
            </h3>
            <p className="text-xs text-slate-400">
              空值表示使用预设默认；正文链接色未覆写时自动跟随品牌主色有效值。
            </p>
            {THEME_TOKEN_KEYS.map((key) => {
              const value = draft[key];
              const fallback =
                key === "bodyLink" ? localTokens.brandPrimary : tokens[key];
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-3 py-2"
                >
                  <span className="w-32 shrink-0 text-sm text-slate-700">
                    {THEME_TOKEN_LABELS[key]}
                  </span>
                  <span
                    aria-hidden
                    className="h-6 w-6 shrink-0 rounded border border-slate-200"
                    style={{ background: value ?? fallback }}
                  />
                  <label className="sr-only" htmlFor={`theme-color-${key}`}>
                    {THEME_TOKEN_LABELS[key]}颜色
                  </label>
                  <input
                    id={`theme-color-${key}`}
                    type="color"
                    className="h-8 w-10 cursor-pointer rounded border border-slate-300 bg-white p-0.5"
                    value={String(value ?? fallback)}
                    disabled={busy}
                    onChange={(e) => patch(key, e.target.value.toUpperCase())}
                  />
                  <label className="sr-only" htmlFor={`theme-hex-${key}`}>
                    {THEME_TOKEN_LABELS[key]}十六进制值
                  </label>
                  <input
                    id={`theme-hex-${key}`}
                    className={`${fieldClass} w-28 font-mono`}
                    value={value ?? ""}
                    placeholder={
                      value === null
                        ? key === "bodyLink"
                          ? "跟随品牌主色"
                          : "预设默认"
                        : ""
                    }
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.value.trim();
                      patch(key, next === "" ? null : next.toUpperCase());
                    }}
                    aria-invalid={
                      value !== null && !THEME_HEX_PATTERN.test(value)
                    }
                  />
                </div>
              );
            })}
            <p className="text-xs text-slate-400">
              对比度为提示，不阻断保存，也不会自动改稿；正式呈现以保存后的服务器解析为准。
            </p>
          </div>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-700">主题预览</h3>
              <div
                role="group"
                aria-label="预览设备"
                className="flex gap-1 rounded-lg border border-slate-200 p-1"
              >
                {(["desktop", "mobile"] as const).map((mode) => (
                  <button
                    key={mode}
                    className={`rounded px-3 py-1 text-xs ${
                      device === mode
                        ? "bg-brand-600 text-white"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                    aria-pressed={device === mode}
                    onClick={() => setDevice(mode)}
                  >
                    {mode === "desktop" ? "桌面" : "移动"}
                  </button>
                ))}
              </div>
            </div>
            <ThemePreview device={device} tokens={localTokens} />
          </div>
        </div>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold text-slate-800">对比度提示</h2>
          <span
            className={`rounded-full px-3 py-1 text-xs ${
              summary.tone === "ok"
                ? "bg-emerald-100 text-emerald-800"
                : summary.tone === "warn"
                  ? "bg-amber-100 text-amber-800"
                  : "bg-rose-100 text-rose-800"
            }`}
          >
            {summary.label}
          </span>
          <span className="text-xs text-slate-400">
            按当前草稿输入实时计算；保存后与服务器解析一致，校验以服务器为准。
          </span>
        </div>
        <table className="mt-4 w-full max-w-3xl text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-400">
              <th className="py-2 pr-3">前景令牌</th>
              <th className="py-2 pr-3">背景令牌</th>
              <th className="py-2 pr-3">对比度</th>
              <th className="py-2">提示</th>
            </tr>
          </thead>
          <tbody>
            {localContrast.map((check) => (
              <tr
                key={`${check.foreground}/${check.background}`}
                className="border-b border-slate-100"
              >
                <td className="py-2 pr-3">
                  {THEME_TOKEN_LABELS[check.foreground]}
                </td>
                <td className="py-2 pr-3">
                  {THEME_TOKEN_LABELS[check.background]}
                </td>
                <td className="py-2 pr-3 font-mono">
                  {check.ratio.toFixed(2).replace(/\.?0+$/, "")}:1
                </td>
                <td className="py-2">
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${
                      check.level === "ok"
                        ? "bg-emerald-100 text-emerald-800"
                        : check.level === "warn"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {levelText[check.level]}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-800">未发布差异</h2>
            <p className="mt-1 text-sm text-slate-600">
              {activeTokens
                ? `与线上 Publication ${resolution.activePublicationId} 相比，有 ${unpublished.length} 项颜色差异。`
                : "尚无已激活 Publication，主题暂无已发布基线可比对。"}
            </p>
          </div>
          <button
            className={buttonClass}
            disabled={busy || !activeTokens || unpublished.length === 0}
            title={
              activeTokens
                ? "将线上完整主题填入本地表单，仍需保存草稿；不会切换 Publication"
                : "需要已激活 Publication 的主题快照"
            }
            onClick={() => {
              if (activeTokens) {
                setDraft({ ...activeTokens });
                setMessage(
                  "已将线上主题填入表单，保存草稿后用于后续快照；当前线上 Publication 保持不变。",
                );
              }
            }}
          >
            {activeTokens ? "采用线上主题到表单" : "撤销未发布更改"}
          </button>
        </div>
        {activeTokens && unpublished.length > 0 ? (
          <dl className="mt-4 grid gap-2 text-xs sm:grid-cols-2">
            {unpublished.map((k) => (
              <div key={k} className="rounded-lg bg-slate-50 p-3">
                <dt className="font-medium">{THEME_TOKEN_LABELS[k]}</dt>
                <dd className="mt-1 font-mono">
                  线上 {activeTokens[k]} → 草稿 {localTokens[k]}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>
    </div>
  );
}

/** Fixed-width preview viewport scaled down as one unit (frozen correction:
 * independent fixed-width viewports; no JS in the preview itself). */
function ThemePreview({
  device,
  tokens,
}: {
  device: "desktop" | "mobile";
  tokens: ReturnType<typeof effectiveThemeTokens>;
}) {
  const navItems = ["帮助中心首页", "管理员指南", "开发者接入"];
  const tocItems = ["角色矩阵概览", "空间编辑权限", "常见问题排查"];
  const chrome = (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border"
      style={{
        background: tokens.pageBackground,
        borderColor: tokens.borderDivider,
        color: tokens.bodyText,
      }}
    >
      <div
        className="flex items-center gap-2 border-b px-3 py-2"
        style={{ borderColor: tokens.borderDivider }}
      >
        <span
          className="flex h-6 w-6 items-center justify-center rounded text-xs font-semibold text-white"
          style={{ background: tokens.brandPrimary }}
          aria-hidden
        >
          A
        </span>
        <span className="text-xs font-semibold">AirPLM 帮助中心</span>
        <span
          className="ml-2 flex-1 rounded-full border px-3 py-0.5 text-[10px]"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
            background: tokens.containerBackground,
          }}
        >
          在帮助中心搜索…
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          className="w-40 shrink-0 space-y-1 border-r px-3 py-2 text-xs"
          style={{
            background: tokens.sidebarBackground,
            borderColor: tokens.borderDivider,
          }}
        >
          {navItems.map((item, i) => (
            <div
              key={item}
              className="rounded px-2 py-1"
              style={
                i === 0
                  ? { background: tokens.containerBackground }
                  : { color: tokens.mutedText }
              }
            >
              {item}
            </div>
          ))}
        </div>
        <div className="min-w-0 flex-1 space-y-2 px-4 py-3 text-xs">
          <div className="text-sm font-semibold">用户与角色权限配置指南</div>
          <p style={{ color: tokens.bodyText }}>
            本指南说明组织角色、空间权限与多渠道发布站点的访问控制矩阵。
          </p>
          <div
            className="rounded border-l-4 px-3 py-2"
            style={{
              background: tokens.containerBackground,
              borderColor: tokens.brandPrimary,
            }}
          >
            提示：站点访问策略与文档权限相互独立。
          </div>
          <p>
            <span style={{ color: tokens.bodyLink }}>查看权限管理细节</span>
            <span style={{ color: tokens.mutedText }}>（链接色示例）</span>
          </p>
          <div
            className="space-y-1 rounded px-3 py-2 font-mono text-[10px]"
            style={{
              background: tokens.containerBackground,
              color: tokens.mutedText,
            }}
          >
            <div>GET /api/v1/projects/{"{projectId}"}</div>
            <div>Authorization: Bearer &lt;token&gt;</div>
          </div>
          <p style={{ color: tokens.bodyText }}>
            每个发布渠道使用独立导航与呈现配置；构建生成不可变快照，显式激活后读者可见。
          </p>
          <p style={{ color: tokens.mutedText }}>
            最后更新于 2026-10-24 · 约 4 分钟 · 最近更新
          </p>
        </div>
        {device === "desktop" && (
          <div
            className="hidden w-32 shrink-0 space-y-1 border-l px-3 py-2 text-[10px] lg:block"
            style={{
              borderColor: tokens.borderDivider,
              color: tokens.mutedText,
            }}
          >
            本页目录
            {tocItems.map((item) => (
              <div key={item}>{item}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
  if (device === "desktop") {
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="h-[570px] w-full overflow-hidden">
          <div
            style={{
              width: 1120,
              height: 760,
              transform: "scale(0.75)",
              transformOrigin: "top left",
            }}
            data-testid="theme-preview-desktop"
          >
            {chrome}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-center overflow-hidden rounded-xl border border-slate-200 py-4">
      <div
        className="h-[595px] overflow-hidden"
        style={{
          width: 390,
          transform: "scale(0.85)",
          transformOrigin: "top center",
        }}
        data-testid="theme-preview-mobile"
      >
        {chrome}
      </div>
    </div>
  );
}
