import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteNavigationNode,
  type SiteService,
  type SiteThemeResolutionV2,
  type ThemeTokenOverrides,
} from "../../services/siteService.ts";
import {
  HttpAssetService,
  type AssetService,
  type CoreAssetVersionDetails,
} from "../../services/assetService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Button,
  Checkbox,
  ConsoleIcon,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
} from "@docfabric/ui";
import { AsyncState, Section, StatusBadge } from "../patterns/index.ts";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { SiteThemeTemplatePicker } from "./site-theme-parts/SiteThemeTemplatePicker.tsx";
import { SiteThemeDialogs } from "./site-theme-parts/SiteThemeDialogs.tsx";
import { SiteThemePreviewColumn } from "./site-theme-parts/SiteThemePreviewColumn.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { LazyAssetPreview } from "../assets/AssetPreview.tsx";
import {
  THEME_HEX_PATTERN,
  THEME_TOKEN_KEYS,
  THEME_TOKEN_LABELS,
  appearanceDiffItems,
  appearanceEqual,
  appearanceForSave,
  describeSiteThemeProblem,
  effectiveDarkThemeTokens,
  effectiveThemeTokens,
  emptyOverrides,
  normalizeSiteAppearance,
  overriddenCount,
  overridesEqual,
  resolveTemplatePreset,
  themeContrastReport,
  themeContrastSummary,
  themeRatio,
  validateSiteThemeDraft,
  type SiteAppearance,
  type SiteAppearanceLink,
  type SiteColorMode,
  type SiteContentWidth,
  type SiteHomeMode,
  type SiteTemplateKey,
  type ThemeTokenKey,
} from "./siteTheme.ts";

type AssetSlotKey = "logoAssetId" | "darkLogoAssetId" | "faviconAssetId";

interface BoundAssetInfo {
  assetId: string;
  name: string;
  version: number;
  mediaType: string;
  details?: CoreAssetVersionDetails;
  previewDataUrl?: string;
  missing?: boolean;
}

interface SavedThemeSnapshot {
  presetKey: string;
  overrides: ThemeTokenOverrides;
  appearance: SiteAppearance;
}

function collectPreviewNavLabels(nodes: SiteNavigationNode[]): string[] {
  const labels: string[] = [];
  const visit = (items: SiteNavigationNode[]) => {
    for (const node of items) {
      if (node.label.trim()) labels.push(node.label.trim());
      if (labels.length >= 6) return;
      if (node.children?.length) visit(node.children);
    }
  };
  visit(nodes);
  return labels;
}

/**
 * 站点「主题与模板」统一配置页签（P3-T042 / ADR-058）：
 * - 5 套模板可视化布局卡片与“保留/重置自定义配色”确认；
 * - 受控外观配置（明暗模式 / 首页模式 / 阅读宽度 / Logo 与 Favicon 素材库选图 / 公告条 / Hero / 顶栏外链 / 页脚）；
 * - 8 色令牌覆写、浅色对比度表与深色自适应预览；
 * - 随模板/明暗/视口动态切换的实时预览窗；
 * - 保存只更新站点草稿，绝不直接变更线上已激活发布版本。
 */
export function SiteThemeTab({
  site,
  frozen = false,
  service,
  assetService,
  onSiteUpdated,
}: {
  site: Tagged<Site>;
  frozen?: boolean;
  service?: SiteService;
  assetService?: AssetService;
  onSiteUpdated?: (updated: Tagged<Site>) => void;
}) {
  const client: SiteService = useMemo(
    () => service ?? new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [service],
  );
  const assetsClient: AssetService = useMemo(
    () =>
      assetService ?? new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [assetService],
  );

  const archived = frozen || site.value.lifecycle === "archived";
  const canManage =
    site.value.authorization.role === "administrator" ||
    site.value.ownerUserId === site.value.authorization.principalId;
  const canEdit = !archived && canManage;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [auxError, setAuxError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedThemeSnapshot | null>(null);
  const [draftPresetKey, setDraftPresetKey] = useState<string>(
    site.value.draft.themePreset || "help-center",
  );
  const [draftOverrides, setDraftOverrides] =
    useState<ThemeTokenOverrides | null>(null);
  const [draftAppearance, setDraftAppearance] = useState<SiteAppearance | null>(
    null,
  );
  const [etag, setEtag] = useState("");
  const [resolution, setResolution] = useState<SiteThemeResolutionV2 | null>(
    null,
  );
  const [navLabels, setNavLabels] = useState<string[]>([]);

  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [previewMode, setPreviewMode] = useState<"light" | "dark">("light");
  const [previewPage, setPreviewPage] = useState<"home" | "doc">("home");
  const [expandedPreviewOpen, setExpandedPreviewOpen] = useState(false);
  const expandTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [pendingTemplateSwitch, setPendingTemplateSwitch] =
    useState<SiteTemplateKey | null>(null);
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false);
  const [pickerSlot, setPickerSlot] = useState<AssetSlotKey | null>(null);
  const [boundAssets, setBoundAssets] = useState<
    Partial<Record<AssetSlotKey, BoundAssetInfo>>
  >({});

  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    setAuxError(null);
    try {
      const [themeRes, previewRes, navRes] = await Promise.all([
        client.theme(site.value.siteId),
        client.themeResolution(site.value.siteId),
        client.navigation(site.value.siteId).catch((failure: unknown) => {
          setAuxError(optionalLoadFailure(failure, "导航预览标签") ?? null);
          return null;
        }),
      ]);
      if (n !== seq.current) return;
      const presetKey =
        themeRes.value.presetKey ??
        previewRes.value.preset.key ??
        site.value.draft.themePreset ??
        "help-center";
      const normalizedAppearance = normalizeSiteAppearance(
        themeRes.value.appearance ?? previewRes.value.appearance,
        presetKey,
        previewRes.value.preset,
      );
      setSaved({
        presetKey,
        overrides: structuredClone(themeRes.value.overrides),
        appearance: structuredClone(normalizedAppearance),
      });
      setDraftPresetKey(presetKey);
      setDraftOverrides(structuredClone(themeRes.value.overrides));
      setDraftAppearance(structuredClone(normalizedAppearance));
      setEtag(themeRes.etag);
      setResolution(previewRes.value);
      setPreviewMode(
        normalizedAppearance.colorMode === "dark" ? "dark" : "light",
      );
      setPreviewPage(
        normalizedAppearance.homeMode === "first-doc" ? "doc" : "home",
      );
      if (navRes?.value.nodes) {
        setNavLabels(collectPreviewNavLabels(navRes.value.nodes));
      } else {
        setNavLabels([]);
      }
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, site.value.siteId, site.value.draft.themePreset]);

  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);

  // Resolve metadata + preview image URL for bound Logo / Dark Logo / Favicon.
  const logoId = draftAppearance?.logoAssetId ?? null;
  const darkLogoId = draftAppearance?.darkLogoAssetId ?? null;
  const faviconId = draftAppearance?.faviconAssetId ?? null;

  useEffect(() => {
    let active = true;
    const slots: Array<[AssetSlotKey, string | null]> = [
      ["logoAssetId", logoId],
      ["darkLogoAssetId", darkLogoId],
      ["faviconAssetId", faviconId],
    ];
    void Promise.all(
      slots.map(async ([slot, assetId]) => {
        if (!assetId) return [slot, undefined] as const;
        try {
          const asset = (await assetsClient.getAsset(assetId)).value;
          const details = await assetsClient.getAssetVersion(
            assetId,
            asset.currentVersion,
          );
          let previewDataUrl: string | undefined;
          try {
            if (
              details.mediaType === "image/svg+xml" ||
              details.mediaType === "image/x-icon"
            ) {
              const content = await assetsClient.getAssetVersionContent(
                assetId,
                asset.currentVersion,
              );
              previewDataUrl = `data:${content.mediaType};base64,${content.content}`;
            } else if (details.image.previewState === "ready") {
              const preview = await assetsClient.getAssetVersionPreview(
                assetId,
                asset.currentVersion,
                "thumbnail",
              );
              if (preview.preview) {
                previewDataUrl = `data:${preview.preview.mediaType};base64,${preview.preview.content}`;
              }
            }
          } catch {
            // Thumbnail fetch failure keeps metadata & neutral icon fallback.
          }
          return [
            slot,
            {
              assetId,
              name: asset.name,
              version: asset.currentVersion,
              mediaType: details.mediaType,
              details,
              previewDataUrl,
            } satisfies BoundAssetInfo,
          ] as const;
        } catch {
          return [
            slot,
            {
              assetId,
              name: "不可用素材",
              version: 0,
              mediaType: "unknown",
              missing: true,
            } satisfies BoundAssetInfo,
          ] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Partial<Record<AssetSlotKey, BoundAssetInfo>> = {};
      for (const [slot, info] of entries) {
        if (info) next[slot] = info;
      }
      setBoundAssets(next);
    });
    return () => {
      active = false;
    };
  }, [assetsClient, logoId, darkLogoId, faviconId]);

  const activePreset = useMemo(
    () => resolveTemplatePreset(draftPresetKey, resolution?.preset),
    [draftPresetKey, resolution?.preset],
  );

  const dirty = useMemo(() => {
    if (!saved || !draftOverrides || !draftAppearance) return false;
    return (
      draftPresetKey !== saved.presetKey ||
      !overridesEqual(draftOverrides, saved.overrides) ||
      !appearanceEqual(draftAppearance, saved.appearance, draftPresetKey)
    );
  }, [saved, draftPresetKey, draftOverrides, draftAppearance]);

  const localTokens = useMemo(
    () =>
      effectiveThemeTokens(
        draftOverrides ?? emptyOverrides(),
        activePreset.lightTokens,
      ),
    [draftOverrides, activePreset.lightTokens],
  );

  const localDarkTokens = useMemo(
    () =>
      effectiveDarkThemeTokens(
        draftOverrides ?? emptyOverrides(),
        activePreset.darkTokens,
      ),
    [draftOverrides, activePreset.darkTokens],
  );

  const localContrast = useMemo(
    () => themeContrastReport(localTokens),
    [localTokens],
  );
  const summary = themeContrastSummary(localContrast);

  const validation = useMemo(
    () =>
      draftOverrides && draftAppearance
        ? validateSiteThemeDraft(draftOverrides, draftAppearance)
        : { valid: true, fieldErrors: {}, summary: [] },
    [draftOverrides, draftAppearance],
  );

  const status = (error as (Error & { status?: number }) | null)?.status;
  const conflict = status === 412 || status === 428;

  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载主题与模板配置…"
      />
    );
  if (status === 403 && !saved)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看主题与模板配置"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  if (!saved || !draftOverrides || !draftAppearance || !resolution)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法加载主题与模板配置"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );

  const activeTokens = resolution.activeTokens;
  const unpublishedColorDiffs = activeTokens
    ? THEME_TOKEN_KEYS.filter((k) => localTokens[k] !== activeTokens[k])
    : [];
  const unpublishedAppearanceDiffs = appearanceDiffItems(
    draftAppearance,
    resolution.activeAppearance,
    draftPresetKey,
  );
  const totalUnpublishedCount =
    unpublishedColorDiffs.length + unpublishedAppearanceDiffs.length;

  const commitTemplateSwitch = (
    nextKey: SiteTemplateKey,
    resetOverrides: boolean,
  ) => {
    const prevPreset = resolveTemplatePreset(draftPresetKey, resolution.preset);
    const nextPreset = resolveTemplatePreset(nextKey, resolution.preset);
    setDraftPresetKey(nextKey);
    if (resetOverrides) {
      setDraftOverrides(emptyOverrides());
    }
    setDraftAppearance((current) => {
      if (!current) return current;
      const nextHomeMode =
        current.homeMode === prevPreset.recommendedHomeMode
          ? nextPreset.recommendedHomeMode
          : current.homeMode;
      const nextWidth =
        current.contentWidth === prevPreset.recommendedWidth
          ? nextPreset.recommendedWidth
          : current.contentWidth;
      return {
        ...current,
        homeMode: nextHomeMode,
        contentWidth: nextWidth,
      };
    });
    setPendingTemplateSwitch(null);
    setMessage("");
  };

  const handleSelectTemplate = (nextKey: SiteTemplateKey) => {
    if (!canEdit || busy || nextKey === draftPresetKey) return;
    if (overriddenCount(draftOverrides) > 0) {
      setPendingTemplateSwitch(nextKey);
      return;
    }
    commitTemplateSwitch(nextKey, false);
  };

  const save = () =>
    (async () => {
      if (!canEdit || !validation.valid) return;
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        const payloadAppearance = appearanceForSave(
          draftAppearance,
          draftPresetKey,
        );
        const result = await client.replaceTheme(
          site.value.siteId,
          {
            presetKey: draftPresetKey,
            overrides: draftOverrides,
            appearance: payloadAppearance,
          },
          etag,
        );
        const preview = await client.themeResolution(site.value.siteId);
        const nextPreset =
          result.value.presetKey ?? preview.value.preset.key ?? draftPresetKey;
        const nextAppearance = normalizeSiteAppearance(
          result.value.appearance ?? preview.value.appearance,
          nextPreset,
          preview.value.preset,
        );
        setEtag(result.etag);
        setSaved({
          presetKey: nextPreset,
          overrides: structuredClone(result.value.overrides),
          appearance: structuredClone(nextAppearance),
        });
        setDraftPresetKey(nextPreset);
        setDraftOverrides(structuredClone(result.value.overrides));
        setDraftAppearance(structuredClone(nextAppearance));
        setResolution(preview.value);
        if (onSiteUpdated) {
          const latestSite = await client
            .get(site.value.siteId)
            .catch((failure: unknown) => {
              setAuxError(optionalLoadFailure(failure, "站点最新草稿") ?? null);
              return null;
            });
          if (latestSite) onSiteUpdated(latestSite);
        }
        setMessage("主题与模板草稿已保存；当前线上发布版本保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();

  const patchOverride = (key: ThemeTokenKey, value: string | null) =>
    setDraftOverrides((current) =>
      current === null ? current : { ...current, [key]: value },
    );

  const patchAppearance = (
    updater: (current: SiteAppearance) => SiteAppearance,
  ) =>
    setDraftAppearance((current) =>
      current === null ? current : updater(current),
    );

  const presetDefaults = activePreset.lightTokens;
  const darkBrandRatio = themeRatio(
    localDarkTokens.brandPrimary,
    localDarkTokens.containerBackground,
  );
  const darkBrandLifted =
    Boolean(draftOverrides.brandPrimary) &&
    localDarkTokens.brandPrimary.toUpperCase() !==
      draftOverrides.brandPrimary?.toUpperCase();

  const headerLinks = draftAppearance.headerLinks ?? [];
  const quickTopics = draftAppearance.hero?.quickTopics ?? [];
  const footerColumns = draftAppearance.footer?.columns ?? [];
  const footerEnabled = draftAppearance.footer !== null;

  const updateHeaderLink = (
    index: number,
    patch: Partial<SiteAppearanceLink>,
  ) => {
    patchAppearance((cur) => {
      const next = [...(cur.headerLinks ?? [])];
      next[index] = { ...(next[index] ?? { label: "", url: "" }), ...patch };
      return { ...cur, headerLinks: next };
    });
  };

  const addHeaderLink = () => {
    if (headerLinks.length >= 5) return;
    patchAppearance((cur) => ({
      ...cur,
      headerLinks: [...(cur.headerLinks ?? []), { label: "", url: "" }],
    }));
  };

  const removeHeaderLink = (index: number) => {
    patchAppearance((cur) => ({
      ...cur,
      headerLinks: (cur.headerLinks ?? []).filter((_, i) => i !== index),
    }));
  };

  const previewTokens = previewMode === "dark" ? localDarkTokens : localTokens;

  return (
    <div className="space-y-3.5" data-testid="site-theme-tab">
      {archived && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
        >
          <ConsoleIcon name="archive" size={16} className="shrink-0" />
          项目或站点已归档，主题与模板配置已冻结；仅支持只读查看与预览。
        </div>
      )}
      {!archived && !canManage && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-info-border bg-info-surface px-4 py-2.5 text-[13px] text-info-surface-foreground"
        >
          <ConsoleIcon name="lock" size={16} className="shrink-0" />
          当前账号为只读查看权限；仅项目管理员或当前站点负责人可保存主题与模板更改。
        </div>
      )}
      {auxError && (
        <AuxiliaryNotice message={auxError} onRetry={() => void load()} />
      )}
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
          {describeSiteThemeProblem(error)}
        </div>
      )}
      {conflict && (
        <div
          role="alert"
          data-testid="theme-conflict-banner"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
        >
          <span className="min-w-0 flex-1">
            {describeSiteThemeProblem(error)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setReloadConfirmOpen(true)}
          >
            重新加载
          </Button>
        </div>
      )}

      <Section
        title={
          <>
            主题与模板
            <StatusBadge tone="info" className="ml-2">
              草稿预览
            </StatusBadge>
            <StatusBadge tone="neutral" className="ml-1">
              当前模板：{activePreset.zhLabel} ({activePreset.key})
              {activePreset.recognized ? "" : "（未识别，按冻结基线呈现）"}
            </StatusBadge>
            <StatusBadge tone="neutral" className="ml-1">
              已自定义 {overriddenCount(draftOverrides)} /{" "}
              {THEME_TOKEN_KEYS.length} 色
            </StatusBadge>
          </>
        }
        description="统一配置站点模板、明暗模式、品牌标识、受控外观与颜色令牌。保存仅写入草稿，构建并显式激活后对读者生效；不支持自定义 CSS/JS 或外部主题上传。"
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                !canEdit || busy || overriddenCount(draftOverrides) === 0
              }
              onClick={() => setDraftOverrides(emptyOverrides())}
            >
              恢复模板默认配色
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                !canEdit || busy || !validation.valid || (!dirty && etag !== "")
              }
              onClick={() => void save()}
            >
              {busy ? "保存中…" : "保存主题与模板"}
            </Button>
          </>
        }
      >
        {!activePreset.recognized && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
          >
            站点草稿预设 “{activePreset.key}
            ”不在已知模板目录中，已按冻结基线呈现有效令牌；请直接从下方选择 5
            套标准模板之一替换。
          </div>
        )}

        {/* 1. 模板可视化选择区 */}
        <SiteThemeTemplatePicker
          draftPresetKey={draftPresetKey}
          busy={busy}
          canEdit={canEdit}
          onSelectTemplate={handleSelectTemplate}
        />

        {/* 2. 左侧配置表单 + 右侧动态多模板预览窗 */}
        <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,6fr)_minmax(0,6fr)]">
          <fieldset disabled={!canEdit || busy} className="min-w-0 space-y-4">
            {!validation.valid && (
              <div
                role="alert"
                className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground"
              >
                <p className="font-semibold">请修正以下外观配置校验问题：</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {validation.summary.slice(0, 4).map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 受控外观配置区 */}
            <div className="space-y-4 rounded-xl border border-border bg-surface p-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  2. 受控外观配置
                </h3>
                <p className="text-xs text-muted-foreground">
                  覆盖默认明暗模式、首页入口、正文宽度、品牌标识与导航页脚（仅保存白名单字段）。
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel>默认明暗模式</FieldLabel>
                  <div
                    role="group"
                    aria-label="默认明暗模式"
                    className="inline-flex w-fit flex-wrap gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["light", "浅色"],
                        ["dark", "深色"],
                        ["system", "跟随系统"],
                      ] as const
                    ).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="xs"
                        variant={
                          draftAppearance.colorMode === mode
                            ? "secondary"
                            : "ghost"
                        }
                        aria-pressed={draftAppearance.colorMode === mode}
                        onClick={() => {
                          patchAppearance((cur) => ({
                            ...cur,
                            colorMode: mode as SiteColorMode,
                          }));
                          if (mode === "light" || mode === "dark") {
                            setPreviewMode(mode);
                          }
                        }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </Field>

                <Field>
                  <FieldLabel>首页入口模式</FieldLabel>
                  <div
                    role="group"
                    aria-label="首页入口模式"
                    className="inline-flex w-fit flex-wrap gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["portal", "门户首页"],
                        ["first-doc", "直达首篇"],
                      ] as const
                    ).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="xs"
                        variant={
                          draftAppearance.homeMode === mode
                            ? "secondary"
                            : "ghost"
                        }
                        aria-pressed={draftAppearance.homeMode === mode}
                        onClick={() => {
                          patchAppearance((cur) => ({
                            ...cur,
                            homeMode: mode as SiteHomeMode,
                          }));
                          setPreviewPage(mode === "first-doc" ? "doc" : "home");
                        }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </Field>

                <Field>
                  <FieldLabel>正文阅读宽度</FieldLabel>
                  <div
                    role="group"
                    aria-label="正文阅读宽度"
                    className="inline-flex w-fit flex-wrap gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["standard", "标准 760px"],
                        ["wide", "宽幅 920px"],
                      ] as const
                    ).map(([width, label]) => (
                      <Button
                        key={width}
                        type="button"
                        size="xs"
                        variant={
                          draftAppearance.contentWidth === width
                            ? "secondary"
                            : "ghost"
                        }
                        aria-pressed={draftAppearance.contentWidth === width}
                        onClick={() =>
                          patchAppearance((cur) => ({
                            ...cur,
                            contentWidth: width as SiteContentWidth,
                          }))
                        }
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="appearance-brand-subtitle">
                  品牌副标题（可选，≤ 60 字符）
                </FieldLabel>
                <Input
                  id="appearance-brand-subtitle"
                  size="sm"
                  maxLength={60}
                  placeholder={activePreset.defaultSubtitle}
                  value={draftAppearance.brandSubtitle ?? ""}
                  aria-invalid={Boolean(validation.fieldErrors.brandSubtitle)}
                  onChange={(e) =>
                    patchAppearance((cur) => ({
                      ...cur,
                      brandSubtitle: e.target.value || null,
                    }))
                  }
                />
                <FieldDescription>
                  留空时自动跟随所选模板副标题（当前默认：「
                  {activePreset.defaultSubtitle}」）。
                </FieldDescription>
              </Field>

              {/* 品牌标识素材选择器 */}
              <div className="space-y-2">
                <FieldLabel>品牌标识图片（来自当前项目素材库）</FieldLabel>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(
                    [
                      ["logoAssetId", "浅色 Logo", "建议 PNG/SVG 横版标识"],
                      [
                        "darkLogoAssetId",
                        "深色 Logo（可选）",
                        "深色模式下优先使用",
                      ],
                      ["faviconAssetId", "站点 Favicon", "支持 PNG/SVG/ICO"],
                    ] as const
                  ).map(([slot, label, hint]) => {
                    const assetId = draftAppearance[slot] ?? null;
                    const info = boundAssets[slot];
                    return (
                      <div
                        key={slot}
                        className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-muted/30 p-2.5"
                        data-testid={`appearance-asset-${slot}`}
                      >
                        <div className="flex items-start gap-2.5">
                          <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-surface">
                            {assetId &&
                            info &&
                            !info.missing &&
                            info.details ? (
                              <LazyAssetPreview
                                assetId={info.assetId}
                                version={info.version}
                                mediaType={info.mediaType}
                                image={info.details.image}
                                alt={info.name}
                                loadPreview={(signal) =>
                                  assetsClient.getAssetVersionPreview(
                                    info.assetId,
                                    info.version,
                                    "thumbnail",
                                    signal,
                                  )
                                }
                                loadVector={(signal) =>
                                  assetsClient.getAssetVersionContent(
                                    info.assetId,
                                    info.version,
                                    signal,
                                  )
                                }
                                imageClassName="h-full w-full object-contain"
                                iconClassName="text-muted-foreground"
                                iconSize={18}
                              />
                            ) : (
                              <ConsoleIcon
                                name={info?.missing ? "warning" : "image"}
                                size={18}
                                className={
                                  info?.missing
                                    ? "text-warning-surface-foreground"
                                    : "text-muted-foreground"
                                }
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-foreground">
                              {label}
                            </p>
                            {assetId ? (
                              info?.missing ? (
                                <p className="mt-0.5 text-[11px] text-warning-surface-foreground">
                                  原素材不可用，请更换或清空
                                </p>
                              ) : info ? (
                                <p
                                  className="mt-0.5 truncate text-[11px] text-muted-foreground"
                                  title={info.name}
                                >
                                  {info.name} · v{info.version}
                                </p>
                              ) : (
                                <p className="mt-0.5 text-[11px] text-muted-foreground">
                                  读取素材信息中…
                                </p>
                              )
                            ) : (
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                {hint}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setPickerSlot(slot)}
                          >
                            {assetId ? "更换" : "选择素材"}
                          </Button>
                          {assetId && (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                patchAppearance((cur) => ({
                                  ...cur,
                                  [slot]: null,
                                }))
                              }
                            >
                              清空
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 顶部公告条 */}
              <div className="space-y-3 rounded-lg border border-border p-3">
                <Field orientation="horizontal">
                  <Checkbox
                    id="appearance-announcement-enabled"
                    checked={Boolean(draftAppearance.announcement?.enabled)}
                    onCheckedChange={(checked) =>
                      patchAppearance((cur) => ({
                        ...cur,
                        announcement: {
                          enabled: checked === true,
                          text: cur.announcement?.text ?? "",
                          linkLabel: cur.announcement?.linkLabel ?? null,
                          linkUrl: cur.announcement?.linkUrl ?? null,
                        },
                      }))
                    }
                  />
                  <div className="space-y-0.5">
                    <FieldLabel htmlFor="appearance-announcement-enabled">
                      显示顶部公告条
                    </FieldLabel>
                    <FieldDescription>
                      用于版本升级通知或重要文档引导（≤ 160 字符）。
                    </FieldDescription>
                  </div>
                </Field>
                {draftAppearance.announcement && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-3">
                      <label
                        htmlFor="appearance-announcement-text"
                        className="mb-1 block text-xs font-medium text-foreground"
                      >
                        公告文案
                      </label>
                      <Input
                        id="appearance-announcement-text"
                        size="sm"
                        maxLength={160}
                        placeholder="例如：新版开放平台文档已上线，欢迎查阅迁移指南。"
                        value={draftAppearance.announcement.text}
                        aria-invalid={Boolean(
                          validation.fieldErrors["announcement.text"],
                        )}
                        onChange={(e) =>
                          patchAppearance((cur) => ({
                            ...cur,
                            announcement: {
                              enabled: cur.announcement?.enabled ?? true,
                              text: e.target.value,
                              linkLabel: cur.announcement?.linkLabel ?? null,
                              linkUrl: cur.announcement?.linkUrl ?? null,
                            },
                          }))
                        }
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="appearance-announcement-link-label"
                        className="mb-1 block text-xs text-muted-foreground"
                      >
                        链接文字（可选）
                      </label>
                      <Input
                        id="appearance-announcement-link-label"
                        size="sm"
                        maxLength={40}
                        placeholder="查看详情"
                        value={draftAppearance.announcement.linkLabel ?? ""}
                        onChange={(e) =>
                          patchAppearance((cur) => ({
                            ...cur,
                            announcement: {
                              enabled: cur.announcement?.enabled ?? true,
                              text: cur.announcement?.text ?? "",
                              linkLabel: e.target.value || null,
                              linkUrl: cur.announcement?.linkUrl ?? null,
                            },
                          }))
                        }
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="appearance-announcement-link-url"
                        className="mb-1 block text-xs text-muted-foreground"
                      >
                        链接地址（/ 相对路径或 https://）
                      </label>
                      <Input
                        id="appearance-announcement-link-url"
                        size="sm"
                        placeholder="/zh-CN/quickstart"
                        value={draftAppearance.announcement.linkUrl ?? ""}
                        aria-invalid={Boolean(
                          validation.fieldErrors["announcement.linkUrl"],
                        )}
                        onChange={(e) =>
                          patchAppearance((cur) => ({
                            ...cur,
                            announcement: {
                              enabled: cur.announcement?.enabled ?? true,
                              text: cur.announcement?.text ?? "",
                              linkLabel: cur.announcement?.linkLabel ?? null,
                              linkUrl: e.target.value || null,
                            },
                          }))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Hero 覆写 */}
              <div className="space-y-3 rounded-lg border border-border p-3">
                <div>
                  <h4 className="text-xs font-semibold text-foreground">
                    首页 Hero 文案覆写（可选）
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    留空将按站点名称与所选模板自动生成结构化首页；内部知识库与空白模板不渲染营销大
                    Hero。
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="appearance-hero-title"
                      className="mb-1 block text-xs text-muted-foreground"
                    >
                      Hero 主标题（≤ 100 字符）
                    </label>
                    <Input
                      id="appearance-hero-title"
                      size="sm"
                      maxLength={100}
                      placeholder={site.value.draft.name}
                      value={draftAppearance.hero?.title ?? ""}
                      onChange={(e) =>
                        patchAppearance((cur) => ({
                          ...cur,
                          hero: {
                            ...(cur.hero ?? {}),
                            title: e.target.value || null,
                          },
                        }))
                      }
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="appearance-hero-subtitle"
                      className="mb-1 block text-xs text-muted-foreground"
                    >
                      Hero 副标题（≤ 240 字符）
                    </label>
                    <Input
                      id="appearance-hero-subtitle"
                      size="sm"
                      maxLength={240}
                      placeholder={activePreset.description}
                      value={draftAppearance.hero?.subtitle ?? ""}
                      onChange={(e) =>
                        patchAppearance((cur) => ({
                          ...cur,
                          hero: {
                            ...(cur.hero ?? {}),
                            subtitle: e.target.value || null,
                          },
                        }))
                      }
                    />
                  </div>
                </div>
                {draftPresetKey === "developer-portal" && (
                  <div data-testid="appearance-cli-command-field">
                    <label
                      htmlFor="appearance-hero-cli"
                      className="mb-1 block text-xs text-muted-foreground"
                    >
                      CLI 快速安装命令条（仅开发者门户模板呈现，≤ 160 字符）
                    </label>
                    <Input
                      id="appearance-hero-cli"
                      size="sm"
                      className="font-mono"
                      maxLength={160}
                      placeholder="npx @docfabric/cli init"
                      value={draftAppearance.hero?.cliCommand ?? ""}
                      onChange={(e) =>
                        patchAppearance((cur) => ({
                          ...cur,
                          hero: {
                            ...(cur.hero ?? {}),
                            cliCommand: e.target.value || null,
                          },
                        }))
                      }
                    />
                  </div>
                )}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      快捷话题芯片（{quickTopics.length} / 6）
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={quickTopics.length >= 6}
                      onClick={() =>
                        patchAppearance((cur) => ({
                          ...cur,
                          hero: {
                            ...(cur.hero ?? {}),
                            quickTopics: [
                              ...(cur.hero?.quickTopics ?? []),
                              { label: "", url: "/" },
                            ],
                          },
                        }))
                      }
                    >
                      添加快捷话题
                    </Button>
                  </div>
                  {quickTopics.map((topic, index) => (
                    <div
                      key={index}
                      className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                    >
                      <Input
                        size="sm"
                        maxLength={40}
                        aria-label={`快捷话题 ${index + 1} 标题`}
                        placeholder="话题名称"
                        value={topic.label}
                        onChange={(e) =>
                          patchAppearance((cur) => {
                            const next = [...(cur.hero?.quickTopics ?? [])];
                            next[index] = {
                              ...(next[index] ?? { label: "", url: "" }),
                              label: e.target.value,
                            };
                            return {
                              ...cur,
                              hero: { ...(cur.hero ?? {}), quickTopics: next },
                            };
                          })
                        }
                      />
                      <Input
                        size="sm"
                        aria-label={`快捷话题 ${index + 1} 链接`}
                        placeholder="/zh-CN/quickstart"
                        value={topic.url}
                        onChange={(e) =>
                          patchAppearance((cur) => {
                            const next = [...(cur.hero?.quickTopics ?? [])];
                            next[index] = {
                              ...(next[index] ?? { label: "", url: "" }),
                              url: e.target.value,
                            };
                            return {
                              ...cur,
                              hero: { ...(cur.hero ?? {}), quickTopics: next },
                            };
                          })
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`移除快捷话题 ${index + 1}`}
                        onClick={() =>
                          patchAppearance((cur) => ({
                            ...cur,
                            hero: {
                              ...(cur.hero ?? {}),
                              quickTopics: (cur.hero?.quickTopics ?? []).filter(
                                (_, i) => i !== index,
                              ),
                            },
                          }))
                        }
                      >
                        移除
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              {/* 顶栏外链 */}
              <div className="space-y-2.5 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">
                      顶栏外链（{headerLinks.length} / 5）
                    </h4>
                    <p className="text-[11px] text-muted-foreground">
                      仅允许站内 / 相对路径或 http(s):// 安全地址，最多 5 项。
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={headerLinks.length >= 5}
                    onClick={addHeaderLink}
                  >
                    添加外链
                  </Button>
                </div>
                {headerLinks.map((link, index) => (
                  <div
                    key={index}
                    className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                  >
                    <Input
                      size="sm"
                      maxLength={40}
                      aria-label={`顶栏外链 ${index + 1} 名称`}
                      placeholder="例如：更新日志"
                      value={link.label}
                      aria-invalid={Boolean(
                        validation.fieldErrors[`headerLinks.${index}.label`],
                      )}
                      onChange={(e) =>
                        updateHeaderLink(index, { label: e.target.value })
                      }
                    />
                    <Input
                      size="sm"
                      aria-label={`顶栏外链 ${index + 1} 地址`}
                      placeholder="https://status.example.com"
                      value={link.url}
                      aria-invalid={Boolean(
                        validation.fieldErrors[`headerLinks.${index}.url`],
                      )}
                      onChange={(e) =>
                        updateHeaderLink(index, { url: e.target.value })
                      }
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`移除顶栏外链 ${index + 1}`}
                      onClick={() => removeHeaderLink(index)}
                    >
                      移除
                    </Button>
                  </div>
                ))}
              </div>

              {/* 页脚（按需开启） */}
              <div className="space-y-3 rounded-lg border border-border p-3">
                <Field orientation="horizontal">
                  <Checkbox
                    id="appearance-footer-enabled"
                    checked={footerEnabled}
                    onCheckedChange={(checked) =>
                      patchAppearance((cur) =>
                        checked === true
                          ? {
                              ...cur,
                              footer: cur.footer ?? {
                                // Enabling the footer should show something at
                                // once; this is an editable form default, not
                                // content the reader invents.
                                copyright: `© ${new Date().getFullYear()} ${site.value.draft.name}`,
                                columns: [],
                              },
                            }
                          : { ...cur, footer: null },
                      )
                    }
                  />
                  <div className="space-y-0.5">
                    <FieldLabel htmlFor="appearance-footer-enabled">
                      显示站点页脚
                    </FieldLabel>
                    <FieldDescription>
                      默认不显示。页脚只呈现你在这里填写的版权声明与链接，不会自动加入文章目录。
                    </FieldDescription>
                  </div>
                </Field>
                {footerEnabled && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold text-foreground">
                          页脚内容（{footerColumns.length} / 2 组链接）
                        </h4>
                        <p className="text-[11px] text-muted-foreground">
                          1 组链接显示为一行；2
                          组带标题的链接显示为分栏。每组最多 6 条，地址限站内
                          `/` 路径或 `https://`。
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={footerColumns.length >= 2}
                        onClick={() =>
                          patchAppearance((cur) => ({
                            ...cur,
                            footer: {
                              copyright: cur.footer?.copyright ?? null,
                              columns: [
                                ...(cur.footer?.columns ?? []),
                                { title: "更多资源", links: [] },
                              ],
                            },
                          }))
                        }
                      >
                        添加链接组
                      </Button>
                    </div>
                    <div>
                      <label
                        htmlFor="appearance-footer-copyright"
                        className="mb-1 block text-xs text-muted-foreground"
                      >
                        版权声明（≤ 160 字符，留空则只显示站点名）
                      </label>
                      <Input
                        id="appearance-footer-copyright"
                        size="sm"
                        maxLength={160}
                        placeholder={`© 2026 ${site.value.draft.name}`}
                        value={draftAppearance.footer?.copyright ?? ""}
                        onChange={(e) =>
                          patchAppearance((cur) => ({
                            ...cur,
                            footer: {
                              copyright: e.target.value || null,
                              columns: cur.footer?.columns ?? [],
                            },
                          }))
                        }
                      />
                    </div>
                    {footerColumns.map((col, colIdx) => (
                      <div
                        key={colIdx}
                        className="space-y-2 rounded-lg border border-border bg-muted/20 p-2.5"
                      >
                        <div className="flex items-center gap-2">
                          <Input
                            size="sm"
                            maxLength={40}
                            aria-label={`页脚列 ${colIdx + 1} 标题`}
                            placeholder="列标题"
                            value={col.title}
                            onChange={(e) =>
                              patchAppearance((cur) => {
                                const cols = [...(cur.footer?.columns ?? [])];
                                cols[colIdx] = {
                                  ...(cols[colIdx] ?? { title: "", links: [] }),
                                  title: e.target.value,
                                };
                                return {
                                  ...cur,
                                  footer: {
                                    copyright: cur.footer?.copyright ?? null,
                                    columns: cols,
                                  },
                                };
                              })
                            }
                          />
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={col.links.length >= 6}
                            onClick={() =>
                              patchAppearance((cur) => {
                                const cols = [...(cur.footer?.columns ?? [])];
                                const target = cols[colIdx] ?? {
                                  title: "",
                                  links: [],
                                };
                                cols[colIdx] = {
                                  ...target,
                                  links: [
                                    ...target.links,
                                    { label: "", url: "/" },
                                  ],
                                };
                                return {
                                  ...cur,
                                  footer: {
                                    copyright: cur.footer?.copyright ?? null,
                                    columns: cols,
                                  },
                                };
                              })
                            }
                          >
                            添加链接
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() =>
                              patchAppearance((cur) => ({
                                ...cur,
                                footer: {
                                  copyright: cur.footer?.copyright ?? null,
                                  columns: (cur.footer?.columns ?? []).filter(
                                    (_, i) => i !== colIdx,
                                  ),
                                },
                              }))
                            }
                          >
                            删除列
                          </Button>
                        </div>
                        {col.links.map((link, linkIdx) => (
                          <div
                            key={linkIdx}
                            className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                          >
                            <Input
                              size="sm"
                              maxLength={40}
                              aria-label={`页脚列 ${colIdx + 1} 链接 ${linkIdx + 1} 名称`}
                              placeholder="链接名称"
                              value={link.label}
                              onChange={(e) =>
                                patchAppearance((cur) => {
                                  const cols = [...(cur.footer?.columns ?? [])];
                                  const target = cols[colIdx] ?? {
                                    title: "",
                                    links: [],
                                  };
                                  const links = [...target.links];
                                  links[linkIdx] = {
                                    ...(links[linkIdx] ?? {
                                      label: "",
                                      url: "",
                                    }),
                                    label: e.target.value,
                                  };
                                  cols[colIdx] = { ...target, links };
                                  return {
                                    ...cur,
                                    footer: {
                                      copyright: cur.footer?.copyright ?? null,
                                      columns: cols,
                                    },
                                  };
                                })
                              }
                            />
                            <Input
                              size="sm"
                              aria-label={`页脚列 ${colIdx + 1} 链接 ${linkIdx + 1} 地址`}
                              placeholder="/zh-CN/faq"
                              value={link.url}
                              onChange={(e) =>
                                patchAppearance((cur) => {
                                  const cols = [...(cur.footer?.columns ?? [])];
                                  const target = cols[colIdx] ?? {
                                    title: "",
                                    links: [],
                                  };
                                  const links = [...target.links];
                                  links[linkIdx] = {
                                    ...(links[linkIdx] ?? {
                                      label: "",
                                      url: "",
                                    }),
                                    url: e.target.value,
                                  };
                                  cols[colIdx] = { ...target, links };
                                  return {
                                    ...cur,
                                    footer: {
                                      copyright: cur.footer?.copyright ?? null,
                                      columns: cols,
                                    },
                                  };
                                })
                              }
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`移除页脚列 ${colIdx + 1} 链接 ${linkIdx + 1}`}
                              onClick={() =>
                                patchAppearance((cur) => {
                                  const cols = [...(cur.footer?.columns ?? [])];
                                  const target = cols[colIdx] ?? {
                                    title: "",
                                    links: [],
                                  };
                                  cols[colIdx] = {
                                    ...target,
                                    links: target.links.filter(
                                      (_, i) => i !== linkIdx,
                                    ),
                                  };
                                  return {
                                    ...cur,
                                    footer: {
                                      copyright: cur.footer?.copyright ?? null,
                                      columns: cols,
                                    },
                                  };
                                })
                              }
                            >
                              移除
                            </Button>
                          </div>
                        ))}
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>

            {/* 8 色令牌覆写 */}
            <div className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
              <h3 className="text-sm font-semibold text-foreground">
                3. 颜色令牌覆写（浅色基线与深色自适应）
              </h3>
              <p className="text-xs text-muted-foreground">
                空值表示跟随「{activePreset.zhLabel}
                」模板默认色板；正文链接色未覆写时自动跟随品牌主色。
              </p>
              {THEME_TOKEN_KEYS.map((key) => {
                const value = draftOverrides[key];
                const fallback =
                  key === "bodyLink"
                    ? localTokens.brandPrimary
                    : presetDefaults[key];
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
                      disabled={!canEdit || busy}
                      onChange={(e) =>
                        patchOverride(key, e.target.value.toUpperCase())
                      }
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
                            : "模板默认"
                          : ""
                      }
                      disabled={!canEdit || busy}
                      onChange={(e) => {
                        const next = e.target.value.trim();
                        patchOverride(
                          key,
                          next === "" ? null : next.toUpperCase(),
                        );
                      }}
                      aria-invalid={
                        value !== null && !THEME_HEX_PATTERN.test(value)
                      }
                    />
                  </div>
                );
              })}
              <div
                className="flex flex-wrap items-center gap-2 rounded-xl border border-info-border bg-info-surface px-3 py-2 text-xs text-info-surface-foreground"
                data-testid="dark-mode-adaptation-hint"
              >
                <span
                  aria-hidden="true"
                  className="size-4 shrink-0 rounded border border-border"
                  style={{ backgroundColor: localDarkTokens.brandPrimary }}
                />
                <span>
                  深色模式自适应预览：品牌主色有效值为{" "}
                  <strong className="font-mono">
                    {localDarkTokens.brandPrimary}
                  </strong>
                  （与深色容器背景对比度{" "}
                  {darkBrandRatio.toFixed(2).replace(/\.?0+$/, "")}:1
                  {darkBrandLifted ? "，已按 WCAG AA ≥ 4.5:1 自动提亮" : ""}
                  ）；深色表面与正文始终锚定所选模板的深色色阶。
                </span>
              </div>
            </div>
          </fieldset>

          <SiteThemePreviewColumn
            site={site}
            resolution={resolution}
            busy={busy}
            canEdit={canEdit}
            device={device}
            setDevice={setDevice}
            previewMode={previewMode}
            setPreviewMode={setPreviewMode}
            previewPage={previewPage}
            setPreviewPage={setPreviewPage}
            draftPresetKey={draftPresetKey}
            activePreset={activePreset}
            draftAppearance={draftAppearance}
            previewTokens={previewTokens}
            localTokens={localTokens}
            localContrast={localContrast}
            summary={summary}
            activeTokens={activeTokens}
            unpublishedColorDiffs={unpublishedColorDiffs}
            unpublishedAppearanceDiffs={unpublishedAppearanceDiffs}
            totalUnpublishedCount={totalUnpublishedCount}
            navLabels={navLabels}
            boundAssets={boundAssets}
            expandTriggerRef={expandTriggerRef}
            expandedPreviewOpen={expandedPreviewOpen}
            setExpandedPreviewOpen={setExpandedPreviewOpen}
            setDraftAppearance={setDraftAppearance}
            setDraftOverrides={setDraftOverrides}
            setMessage={setMessage}
          />
        </div>
      </Section>

      {/* 切换模板时的自定义配色确认弹窗 / 放大预览 / 冲突重载 / 素材选择 */}
      <SiteThemeDialogs
        site={site}
        expandedPreviewOpen={expandedPreviewOpen}
        setExpandedPreviewOpen={setExpandedPreviewOpen}
        pendingTemplateSwitch={pendingTemplateSwitch}
        setPendingTemplateSwitch={setPendingTemplateSwitch}
        reloadConfirmOpen={reloadConfirmOpen}
        setReloadConfirmOpen={setReloadConfirmOpen}
        pickerSlot={pickerSlot}
        setPickerSlot={setPickerSlot}
        expandTriggerRef={expandTriggerRef}
        device={device}
        setDevice={setDevice}
        previewMode={previewMode}
        setPreviewMode={setPreviewMode}
        previewPage={previewPage}
        setPreviewPage={setPreviewPage}
        draftPresetKey={draftPresetKey}
        activePreset={activePreset}
        draftAppearance={draftAppearance}
        draftOverrides={draftOverrides}
        previewTokens={previewTokens}
        navLabels={navLabels}
        boundAssets={boundAssets}
        assetsClient={assetsClient}
        commitTemplateSwitch={commitTemplateSwitch}
        patchAppearance={patchAppearance}
        load={load}
      />
    </div>
  );
}
