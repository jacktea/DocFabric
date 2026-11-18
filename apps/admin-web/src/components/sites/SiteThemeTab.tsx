import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteService,
  type SiteThemeResolution,
  type ThemeTokenOverrides,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Button,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
import {
  AsyncState,
  CopyableId,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { formatSnapshotPrefix } from "./sitePublications.ts";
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
  const client: SiteService = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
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
  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载主题配置…"
      />
    );
  if (status === 403)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看主题配置"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  if (!saved || !draft || !resolution)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法加载主题配置"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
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
      {message && (
        <div
          role="status"
          className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
        >
          {message}
        </div>
      )}
      {error && !conflict && (
        <div
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
        >
          {(error as Error & { status?: number }).status === 409
            ? "项目或站点已归档，主题配置已冻结；读取仍可用。"
            : (error as Error).message}
        </div>
      )}
      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
        >
          <span className="min-w-0 flex-1">
            服务器上的主题草稿已变化，本地输入已保留。请先重新加载核对，再保存。
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </Button>
        </div>
      )}
      <Section
        title={
          <>
            主题
            <StatusBadge tone="info" className="ml-2">
              草稿预览
            </StatusBadge>
            <StatusBadge tone="neutral" className="ml-1">
              预设：{themePresetLabel(resolution.preset.key)}
              {resolution.preset.recognized ? "" : "（未识别，按冻结基线呈现）"}
            </StatusBadge>
            <StatusBadge tone="neutral" className="ml-1">
              已自定义 {overriddenCount(draft)} / {THEME_TOKEN_KEYS.length} 项
            </StatusBadge>
          </>
        }
        description="主题属于站点草稿，保存不会改变当前 Publication；生成快照并构建后，可在发布页比较并激活。令牌为封闭集合，不支持自定义 CSS/JS 或主题上传。"
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || overriddenCount(draft) === 0}
              onClick={() => setDraft(emptyOverrides())}
            >
              恢复预设默认
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || (!dirty && etag !== "")}
              onClick={() => void save()}
            >
              保存主题草稿
            </Button>
          </>
        }
      >
        {!resolution.preset.recognized && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
          >
            站点草稿的主题预设 “{resolution.preset.key}
            ”不在预设目录中，本页按冻结基线呈现有效令牌；可在「设置」页改选已识别预设。
          </div>
        )}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">
              颜色令牌（核心与高级）
            </h3>
            <p className="text-xs text-muted-foreground">
              空值表示使用预设默认；正文链接色未覆写时自动跟随品牌主色有效值。
            </p>
            {THEME_TOKEN_KEYS.map((key) => {
              const value = draft[key];
              const fallback =
                key === "bodyLink" ? localTokens.brandPrimary : tokens[key];
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2"
                >
                  <span className="w-32 shrink-0 text-sm text-foreground">
                    {THEME_TOKEN_LABELS[key]}
                  </span>
                  <span
                    aria-hidden="true"
                    className="size-6 shrink-0 rounded border border-border"
                    style={{ background: value ?? fallback }}
                  />
                  <label className="sr-only" htmlFor={`theme-color-${key}`}>
                    {THEME_TOKEN_LABELS[key]}颜色
                  </label>
                  <input
                    id={`theme-color-${key}`}
                    type="color"
                    className="h-8 w-10 cursor-pointer rounded border border-input bg-surface p-0.5"
                    value={String(value ?? fallback)}
                    disabled={busy}
                    onChange={(e) => patch(key, e.target.value.toUpperCase())}
                  />
                  <label className="sr-only" htmlFor={`theme-hex-${key}`}>
                    {THEME_TOKEN_LABELS[key]}十六进制值
                  </label>
                  <Input
                    id={`theme-hex-${key}`}
                    className="w-28 font-mono"
                    size="sm"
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
            <p className="text-xs text-muted-foreground">
              对比度为提示，不阻断保存，也不会自动改稿；正式呈现以保存后的服务器解析为准。
            </p>
          </div>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                主题预览
              </h3>
              <div
                role="group"
                aria-label="预览设备"
                className="flex gap-1 rounded-lg border border-border p-1"
              >
                {(["desktop", "mobile"] as const).map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="xs"
                    variant={device === mode ? "secondary" : "ghost"}
                    aria-pressed={device === mode}
                    onClick={() => setDevice(mode)}
                  >
                    {mode === "desktop" ? "桌面" : "移动"}
                  </Button>
                ))}
              </div>
            </div>
            <ThemePreview device={device} tokens={localTokens} />
          </div>
        </div>
      </Section>
      <Section
        title={
          <>
            对比度提示
            <StatusBadge
              tone={
                summary.tone === "ok"
                  ? "success"
                  : summary.tone === "warn"
                    ? "warning"
                    : "danger"
              }
              className="ml-2"
            >
              {summary.label}
            </StatusBadge>
          </>
        }
        description="按当前草稿输入实时计算；保存后与服务器解析一致，校验以服务器为准。"
      >
        <div
          role="region"
          aria-label="主题对比度统计"
          tabIndex={0}
          className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
        >
          <Table className="max-w-3xl min-w-[520px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {["前景令牌", "背景令牌", "对比度", "提示"].map((head) => (
                  <TableHead key={head}>{head}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {localContrast.map((check) => (
                <TableRow key={`${check.foreground}/${check.background}`}>
                  <TableCell>{THEME_TOKEN_LABELS[check.foreground]}</TableCell>
                  <TableCell>{THEME_TOKEN_LABELS[check.background]}</TableCell>
                  <TableCell className="font-mono">
                    {check.ratio.toFixed(2).replace(/\.?0+$/, "")}:1
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      tone={
                        check.level === "ok"
                          ? "success"
                          : check.level === "warn"
                            ? "warning"
                            : "danger"
                      }
                    >
                      {levelText[check.level]}
                    </StatusBadge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Section>
      <Section
        title="未发布差异"
        description={
          activeTokens ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>与当前线上发布</span>
              {resolution.activePublicationId ? (
                <CopyableId
                  value={resolution.activePublicationId}
                  label="当前线上快照 ID"
                  prefix={
                    resolution.activeSnapshotNo
                      ? formatSnapshotPrefix(resolution.activeSnapshotNo)
                      : undefined
                  }
                />
              ) : null}
              <span>相比，有 {unpublished.length} 项颜色差异。</span>
            </span>
          ) : (
            "尚无已激活 Publication，主题暂无已发布基线可比对。"
          )
        }
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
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
          </Button>
        }
      >
        {activeTokens && unpublished.length > 0 ? (
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            {unpublished.map((k) => (
              <div key={k} className="rounded-xl bg-muted p-3">
                <dt className="font-medium text-foreground">
                  {THEME_TOKEN_LABELS[k]}
                </dt>
                <dd className="mt-1 font-mono text-secondary-foreground">
                  线上 {activeTokens[k]} → 草稿 {localTokens[k]}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </Section>
    </div>
  );
}

/** Fixed-width preview viewport scaled down as one unit (frozen correction:
 * independent fixed-width viewports; no JS in the preview itself). The preview
 * renders every color through explicit inline token styles, so console theme
 * tokens and dark-mode overrides never leak into the site's presentation. */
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
          aria-hidden="true"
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
      <div className="overflow-hidden rounded-xl border border-border">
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
    <div className="flex justify-center overflow-hidden rounded-xl border border-border py-4">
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
