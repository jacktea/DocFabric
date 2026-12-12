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
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  FieldDescription,
  FieldLabel,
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
  ConfirmAction,
  CopyableId,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { LazyAssetPreview } from "../assets/AssetPreview.tsx";
import { formatSnapshotPrefix } from "./sitePublications.ts";
import {
  SITE_TEMPLATE_CATALOG,
  SITE_TEMPLATE_KEYS,
  THEME_HEX_PATTERN,
  THEME_TOKEN_KEYS,
  THEME_TOKEN_LABELS,
  appearanceDiffItems,
  appearanceEqual,
  appearanceForSave,
  bestOnSolidColor,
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
  themePresetLabel,
  themeRatio,
  validateSiteThemeDraft,
  type SiteAppearance,
  type SiteAppearanceLink,
  type SiteColorMode,
  type SiteContentWidth,
  type SiteHomeMode,
  type SiteTemplateKey,
  type ThemeTokenKey,
  type ThemeTokenSet,
} from "./siteTheme.ts";

const levelText: Record<string, string> = {
  ok: "良好",
  warn: "偏弱",
  fail: "不足",
};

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
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                1. 选择站点模板骨架
              </h3>
              <p className="text-xs text-muted-foreground">
                每套模板拥有独立浅/深双模式色板与首页派生布局；切换不会破坏既有内容与快照。
              </p>
            </div>
          </div>
          <div
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5"
            role="group"
            aria-label="站点模板预设"
          >
            {SITE_TEMPLATE_KEYS.map((key) => {
              const def = SITE_TEMPLATE_CATALOG[key];
              const isSelected = draftPresetKey === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`template-card-${key}`}
                  aria-pressed={isSelected}
                  disabled={!canEdit || busy}
                  onClick={() => handleSelectTemplate(key)}
                  className={`flex flex-col rounded-xl border p-3 text-left transition-[border-color,background-color,box-shadow] ${
                    isSelected
                      ? "border-primary bg-accent/60 ring-2 ring-primary/20"
                      : "border-border bg-surface hover:border-muted-foreground/50"
                  } disabled:cursor-not-allowed disabled:opacity-65`}
                >
                  <TemplateMiniSchematic presetKey={key} />
                  <div className="mt-2.5 flex items-center justify-between gap-1.5">
                    <span className="text-sm font-semibold text-foreground">
                      {def.zhLabel}
                    </span>
                    {isSelected && (
                      <StatusBadge tone="accent">当前</StatusBadge>
                    )}
                  </div>
                  <span className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {def.label}
                  </span>
                  <p className="mt-1.5 text-xs leading-relaxed text-secondary-foreground">
                    {def.structureHint}
                  </p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-2.5">
                    <div
                      className="flex items-center gap-1"
                      aria-hidden="true"
                      title="浅/深模式主色与背景色阶"
                    >
                      <span
                        className="size-3.5 rounded-full border border-border"
                        style={{
                          backgroundColor: def.lightTokens.brandPrimary,
                        }}
                      />
                      <span
                        className="size-3.5 rounded-full border border-border"
                        style={{
                          backgroundColor: def.lightTokens.pageBackground,
                        }}
                      />
                      <span
                        className="size-3.5 rounded-full border border-border"
                        style={{ backgroundColor: def.darkTokens.brandPrimary }}
                      />
                      <span
                        className="size-3.5 rounded-full border border-border"
                        style={{
                          backgroundColor: def.darkTokens.pageBackground,
                        }}
                      />
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {def.recommendedHomeMode === "first-doc"
                        ? "直达首篇"
                        : def.recommendedWidth === "wide"
                          ? "宽幅阅读"
                          : "门户首页"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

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

          {/* 右侧：动态多模板实时预览窗 + 对比度与未发布差异（吸顶平衡左右列高度） */}
          <div className="min-w-0 space-y-4 xl:sticky xl:top-4 xl:self-start">
            <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  实时模板预览
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="预览页面"
                    className="flex gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["home", "首页"],
                        ["doc", "正文"],
                      ] as const
                    ).map(([page, label]) => (
                      <Button
                        key={page}
                        type="button"
                        size="xs"
                        variant={previewPage === page ? "secondary" : "ghost"}
                        aria-pressed={previewPage === page}
                        onClick={() => setPreviewPage(page)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <div
                    role="group"
                    aria-label="预览明暗"
                    className="flex gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["light", "浅色"],
                        ["dark", "深色"],
                      ] as const
                    ).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="xs"
                        variant={previewMode === mode ? "secondary" : "ghost"}
                        aria-pressed={previewMode === mode}
                        onClick={() => setPreviewMode(mode)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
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
                  <Button
                    ref={expandTriggerRef}
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="theme-preview-expand-btn"
                    aria-haspopup="dialog"
                    aria-expanded={expandedPreviewOpen}
                    onClick={() => setExpandedPreviewOpen(true)}
                  >
                    <ConsoleIcon name="open_in_full" size={14} />
                    <span>放大预览</span>
                  </Button>
                </div>
              </div>
              <ThemePreview
                device={device}
                mode={previewMode}
                page={previewPage}
                presetKey={draftPresetKey}
                presetSubtitle={activePreset.defaultSubtitle}
                siteName={site.value.draft.name}
                tokens={previewTokens}
                appearance={draftAppearance}
                navLabels={navLabels}
                logoUrl={
                  previewMode === "dark"
                    ? (boundAssets.darkLogoAssetId?.previewDataUrl ??
                      boundAssets.logoAssetId?.previewDataUrl)
                    : boundAssets.logoAssetId?.previewDataUrl
                }
                faviconUrl={boundAssets.faviconAssetId?.previewDataUrl}
              />
            </div>

            {/* 对比度提示（紧随右侧预览，默认折叠明细、告警时自动展开） */}
            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    对比度提示
                  </h3>
                  <StatusBadge
                    tone={
                      summary.tone === "ok"
                        ? "success"
                        : summary.tone === "warn"
                          ? "warning"
                          : "danger"
                    }
                  >
                    {summary.label}
                  </StatusBadge>
                </div>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                按当前草稿浅色有效色板实时计算；深色模式主色自动保障 ≥ 4.5:1。
              </p>
              <details open={summary.tone !== "ok"} className="mt-2.5 text-xs">
                <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                  查看 {localContrast.length} 组配色对比度明细
                </summary>
                <div
                  role="region"
                  aria-label="主题对比度统计"
                  tabIndex={0}
                  className="mt-2.5 overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
                >
                  <Table className="min-w-[440px]">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        {["前景令牌", "背景令牌", "对比度", "提示"].map(
                          (head) => (
                            <TableHead key={head}>{head}</TableHead>
                          ),
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {localContrast.map((check) => (
                        <TableRow
                          key={`${check.foreground}/${check.background}`}
                        >
                          <TableCell>
                            {THEME_TOKEN_LABELS[check.foreground]}
                          </TableCell>
                          <TableCell>
                            {THEME_TOKEN_LABELS[check.background]}
                          </TableCell>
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
              </details>
            </div>

            {/* 未发布差异 */}
            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    未发布差异
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {activeTokens ? (
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span>与当前线上发布</span>
                        {resolution.activePublicationId ? (
                          <CopyableId
                            value={resolution.activePublicationId}
                            label="当前线上快照 ID"
                            prefix={
                              resolution.activeSnapshotNo
                                ? formatSnapshotPrefix(
                                    resolution.activeSnapshotNo,
                                  )
                                : undefined
                            }
                          />
                        ) : null}
                        <span>
                          相比，有 {totalUnpublishedCount} 项主题与外观差异。
                        </span>
                      </span>
                    ) : (
                      "尚无已激活发布版本，主题与模板暂无已发布基线可比对。"
                    )}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={
                    !canEdit ||
                    busy ||
                    !activeTokens ||
                    totalUnpublishedCount === 0
                  }
                  title={
                    activeTokens
                      ? "将线上主题与外观填入本地表单，仍需保存草稿；不会切换发布版本"
                      : "需要已激活发布版本的主题快照"
                  }
                  onClick={() => {
                    if (activeTokens) {
                      setDraftOverrides({ ...activeTokens });
                      if (resolution.activeAppearance) {
                        setDraftAppearance(
                          normalizeSiteAppearance(
                            resolution.activeAppearance,
                            draftPresetKey,
                            resolution.preset,
                          ),
                        );
                      }
                      setMessage(
                        "已将线上主题与外观填入表单，保存草稿后用于后续快照；当前线上发布版本保持不变。",
                      );
                    }
                  }}
                >
                  {activeTokens ? "采用线上主题到表单" : "撤销未发布更改"}
                </Button>
              </div>
              {activeTokens && totalUnpublishedCount > 0 ? (
                <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                  {unpublishedColorDiffs.map((k) => (
                    <div key={k} className="rounded-xl bg-muted p-2.5">
                      <dt className="font-medium text-foreground">
                        {THEME_TOKEN_LABELS[k]}
                      </dt>
                      <dd className="mt-1 font-mono text-secondary-foreground">
                        线上 {activeTokens[k]} → 草稿 {localTokens[k]}
                      </dd>
                    </div>
                  ))}
                  {unpublishedAppearanceDiffs.map((diff) => (
                    <div key={diff.key} className="rounded-xl bg-muted p-2.5">
                      <dt className="font-medium text-foreground">
                        {diff.label}
                      </dt>
                      <dd className="mt-1 text-secondary-foreground">
                        线上 {diff.activeValue} → 草稿 {diff.draftValue}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          </div>
        </div>
      </Section>

      {/* 切换模板时的自定义配色确认弹窗 */}
      {expandedPreviewOpen && (
        <Dialog
          open={expandedPreviewOpen}
          onOpenChange={setExpandedPreviewOpen}
        >
          <DialogContent
            layout="panel"
            size="4xl"
            className="sm:max-w-[min(94vw,1160px)]"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              expandTriggerRef.current?.focus({ preventScroll: true });
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitleWithHelp help="以完整桌面或移动端比例检视站点头部导航、Hero 区域与正文排版（草稿实时渲染，未激活发布）。">
                放大预览：{activePreset.zhLabel}（{site.value.draft.name}）
              </DialogTitleWithHelp>
            </DialogHeader>
            <DialogBody className="space-y-3 p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="放大预览页面"
                    className="flex gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["home", "首页"],
                        ["doc", "正文"],
                      ] as const
                    ).map(([page, label]) => (
                      <Button
                        key={page}
                        type="button"
                        size="xs"
                        variant={previewPage === page ? "secondary" : "ghost"}
                        aria-pressed={previewPage === page}
                        onClick={() => setPreviewPage(page)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <div
                    role="group"
                    aria-label="放大预览明暗"
                    className="flex gap-1 rounded-lg border border-border p-1"
                  >
                    {(
                      [
                        ["light", "浅色"],
                        ["dark", "深色"],
                      ] as const
                    ).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="xs"
                        variant={previewMode === mode ? "secondary" : "ghost"}
                        aria-pressed={previewMode === mode}
                        onClick={() => setPreviewMode(mode)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <div
                    role="group"
                    aria-label="放大预览设备"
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
              </div>
              <ThemePreview
                expanded
                device={device}
                mode={previewMode}
                page={previewPage}
                presetKey={draftPresetKey}
                presetSubtitle={activePreset.defaultSubtitle}
                siteName={site.value.draft.name}
                tokens={previewTokens}
                appearance={draftAppearance}
                navLabels={navLabels}
                logoUrl={
                  previewMode === "dark"
                    ? (boundAssets.darkLogoAssetId?.previewDataUrl ??
                      boundAssets.logoAssetId?.previewDataUrl)
                    : boundAssets.logoAssetId?.previewDataUrl
                }
                faviconUrl={boundAssets.faviconAssetId?.previewDataUrl}
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}

      {pendingTemplateSwitch && (
        <Dialog
          open={Boolean(pendingTemplateSwitch)}
          onOpenChange={(open) => {
            if (!open) setPendingTemplateSwitch(null);
          }}
        >
          <DialogContent layout="panel" size="md">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitleWithHelp
                help={`当前草稿已覆写 ${overriddenCount(draftOverrides)} 项颜色令牌。切换到「${themePresetLabel(pendingTemplateSwitch)}（${SITE_TEMPLATE_CATALOG[pendingTemplateSwitch].zhLabel}）」时，请选择如何处理这些自定义配色：`}
              >
                切换模板并处理现有自定义配色
              </DialogTitleWithHelp>
            </DialogHeader>
            <DialogBody>
              <p className="text-xs leading-relaxed text-muted-foreground">
                选择「保留当前自定义配色」将把现有 8
                色覆写继续叠加到新模板之上；选择「重置为新模板默认色板」将清空自定义覆写并使用新模板的双模式默认色板。
              </p>
            </DialogBody>
            <DialogFooter className="flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPendingTemplateSwitch(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  commitTemplateSwitch(pendingTemplateSwitch, true)
                }
              >
                重置为新模板默认色板
              </Button>
              <Button
                type="button"
                onClick={() =>
                  commitTemplateSwitch(pendingTemplateSwitch, false)
                }
              >
                保留当前自定义配色
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* 412 冲突确认重载弹窗 */}
      {reloadConfirmOpen && (
        <ConfirmAction
          open={reloadConfirmOpen}
          onOpenChange={setReloadConfirmOpen}
          title="确认重新加载服务器主题配置？"
          description="重新加载将拉取服务器最新版本并覆盖本地未保存的模板、外观与配色输入。"
          confirmLabel="确认重新加载"
          cancelLabel="继续保留本地输入"
          onConfirm={() => {
            setReloadConfirmOpen(false);
            void load();
          }}
        />
      )}

      {/* Logo / 深色 Logo / Favicon 素材选择器 */}
      {pickerSlot && (
        <AssetPickerModal
          projectId={site.value.projectId}
          assetService={assetsClient}
          mode="image"
          allowIco={pickerSlot === "faviconAssetId"}
          hideAltText
          title={
            pickerSlot === "logoAssetId"
              ? "选择站点浅色 Logo 图片"
              : pickerSlot === "darkLogoAssetId"
                ? "选择站点深色模式 Logo 图片"
                : "选择站点 Favicon 图标"
          }
          confirmLabel="使用此素材"
          initialAssetId={draftAppearance[pickerSlot] ?? undefined}
          onSelect={(result) => {
            patchAppearance((cur) => ({
              ...cur,
              [pickerSlot]: result.assetId,
            }));
            setPickerSlot(null);
          }}
          onClose={() => setPickerSlot(null)}
        />
      )}
    </div>
  );
}

/** 模板卡片内的极简结构示意图（仅用于管理端模板选择卡片，不混入 ThemePreview）。 */
function TemplateMiniSchematic({ presetKey }: { presetKey: SiteTemplateKey }) {
  const def = SITE_TEMPLATE_CATALOG[presetKey];
  const brand = def.lightTokens.brandPrimary;
  const bg = def.lightTokens.pageBackground;
  const surface = def.lightTokens.containerBackground;
  const border = def.lightTokens.borderDivider;
  return (
    <div
      aria-hidden="true"
      className="h-20 w-full overflow-hidden rounded-lg border p-2"
      style={{ backgroundColor: bg, borderColor: border }}
    >
      <div
        className="mb-1.5 flex items-center justify-between border-b pb-1"
        style={{ borderColor: border }}
      >
        <span
          className="h-2 w-8 rounded-full"
          style={{ backgroundColor: brand }}
        />
        <span
          className="h-2 w-10 rounded-full"
          style={{ backgroundColor: surface }}
        />
      </div>
      {presetKey === "help-center" && (
        <div className="space-y-1.5">
          <div
            className="mx-auto h-4 w-3/4 rounded"
            style={{ backgroundColor: surface, border: `1px solid ${border}` }}
          />
          <div className="grid grid-cols-3 gap-1">
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
          </div>
        </div>
      )}
      {presetKey === "developer-portal" && (
        <div className="grid grid-cols-[1.1fr_1fr] gap-1.5">
          <div className="space-y-1">
            <div
              className="h-3 w-4/5 rounded"
              style={{ backgroundColor: brand }}
            />
            <div className="h-6 rounded" style={{ backgroundColor: surface }} />
          </div>
          <div
            className="h-10 rounded border"
            style={{ backgroundColor: "#0F172A", borderColor: border }}
          />
        </div>
      )}
      {presetKey === "internal-knowledge" && (
        <div className="space-y-1.5">
          <div className="grid grid-cols-4 gap-1">
            <div
              className="h-3.5 rounded"
              style={{ backgroundColor: surface }}
            />
            <div
              className="h-3.5 rounded"
              style={{ backgroundColor: surface }}
            />
            <div
              className="h-3.5 rounded"
              style={{ backgroundColor: surface }}
            />
            <div
              className="h-3.5 rounded"
              style={{ backgroundColor: surface }}
            />
          </div>
          <div className="grid grid-cols-2 gap-1">
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
          </div>
        </div>
      )}
      {presetKey === "partner-portal" && (
        <div className="space-y-1.5">
          <div className="grid grid-cols-[1.2fr_0.8fr] gap-1">
            <div className="h-5 rounded" style={{ backgroundColor: brand }} />
            <div className="h-5 rounded" style={{ backgroundColor: surface }} />
          </div>
          <div className="grid grid-cols-2 gap-1">
            <div className="h-4 rounded" style={{ backgroundColor: surface }} />
            <div className="h-4 rounded" style={{ backgroundColor: surface }} />
          </div>
        </div>
      )}
      {presetKey === "blank" && (
        <div className="grid grid-cols-[0.35fr_1fr] gap-1.5">
          <div className="h-10 border-r pr-1" style={{ borderColor: border }}>
            <div
              className="h-1.5 w-full rounded"
              style={{ backgroundColor: brand }}
            />
          </div>
          <div className="space-y-1">
            <div
              className="h-2.5 w-2/3 rounded"
              style={{ backgroundColor: brand }}
            />
            <div
              className="h-6 w-full border-t"
              style={{ borderColor: border }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** Fixed-width preview viewport scaled down as one unit (no JS inside preview;
 * every color comes strictly from resolved site tokens so admin console theme
 * classes never leak into the preview canvas). */
function ThemePreview({
  device,
  mode,
  page,
  presetKey,
  presetSubtitle,
  siteName,
  tokens,
  appearance,
  navLabels,
  logoUrl,
  faviconUrl,
  expanded = false,
}: {
  device: "desktop" | "mobile";
  mode: "light" | "dark";
  page: "home" | "doc";
  presetKey: string;
  presetSubtitle: string;
  siteName: string;
  tokens: ThemeTokenSet;
  appearance: SiteAppearance;
  navLabels: string[];
  logoUrl?: string;
  faviconUrl?: string;
  expanded?: boolean;
}) {
  const effectivePage =
    page === "home" && appearance.homeMode === "first-doc" ? "doc" : page;
  const onBrand = bestOnSolidColor(tokens.brandPrimary);
  const subtitle = appearance.brandSubtitle?.trim() || presetSubtitle;
  const heroTitle = appearance.hero?.title?.trim() || siteName;
  const heroSubtitle =
    appearance.hero?.subtitle?.trim() ||
    "结构化文档、可验证发布快照与受控访问策略统一在此呈现。";
  const cliCommand =
    appearance.hero?.cliCommand?.trim() || "npx @docfabric/cli init";
  const headerLinks = (appearance.headerLinks ?? []).slice(0, 5);
  const quickTopics = (appearance.hero?.quickTopics ?? []).length
    ? (appearance.hero?.quickTopics ?? []).slice(0, 6)
    : [
        { label: "快速开始", url: "/" },
        { label: "权限矩阵", url: "/" },
        { label: "发布流程", url: "/" },
      ];
  const sidebarItems = navLabels.length
    ? navLabels.slice(0, 5)
    : ["快速入门", "权限与空间", "发布快照与回滚"];
  const tocItems = ["核心概览", "配置参数", "常见问题"];
  const codeBg = mode === "dark" ? "#05070B" : "#0F172A";
  const codeText = "#E2E8F0";

  const announcementBar =
    appearance.announcement?.enabled && appearance.announcement.text.trim() ? (
      <div
        className="flex items-center justify-center gap-2 border-b px-3 py-1 text-[11px]"
        style={{
          background: tokens.containerBackground,
          borderColor: tokens.borderDivider,
          color: tokens.bodyText,
        }}
      >
        <span
          className="inline-block size-2 rounded-full"
          style={{ background: tokens.brandPrimary }}
        />
        <span className="truncate">{appearance.announcement.text}</span>
        {appearance.announcement.linkLabel ? (
          <span
            className="font-medium underline"
            style={{ color: tokens.bodyLink }}
          >
            {appearance.announcement.linkLabel}
          </span>
        ) : null}
      </div>
    ) : null;

  const headerChrome = (
    <div
      className="flex items-center justify-between gap-2 border-b px-3 py-2"
      style={{
        borderColor: tokens.borderDivider,
        background: tokens.pageBackground,
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        {faviconUrl && device === "desktop" ? (
          <img
            src={faviconUrl}
            alt="Favicon"
            className="size-4 shrink-0 rounded object-contain"
          />
        ) : null}
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={siteName}
            className="h-5 max-w-[96px] shrink-0 object-contain"
          />
        ) : (
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs font-semibold"
            style={{ background: tokens.brandPrimary, color: onBrand }}
            aria-hidden="true"
          >
            {siteName.slice(0, 1).toUpperCase() || "D"}
          </span>
        )}
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold">{siteName}</div>
          <div
            className="truncate text-[10px]"
            style={{ color: tokens.mutedText }}
          >
            {subtitle}
          </div>
        </div>
        {device === "desktop" && (
          <div className="ml-3 flex items-center gap-2.5 text-[11px]">
            <span style={{ color: tokens.brandPrimary, fontWeight: 600 }}>
              概览
            </span>
            <span style={{ color: tokens.mutedText }}>产品文档</span>
            <span style={{ color: tokens.mutedText }}>API 参考</span>
            <span style={{ color: tokens.mutedText }}>FAQ</span>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {device === "desktop" &&
          headerLinks.slice(0, 2).map((link, idx) => (
            <span
              key={idx}
              className="text-[10px] underline"
              style={{ color: tokens.bodyLink }}
            >
              {link.label || "外链"}
            </span>
          ))}
        <span
          className="rounded-md border px-2 py-0.5 text-[10px]"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
            background: tokens.containerBackground,
          }}
        >
          搜索 ⌘K
        </span>
        <span
          className="rounded border px-1.5 py-0.5 text-[10px]"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
          }}
        >
          {mode === "dark" ? "☾" : "☀"}
        </span>
      </div>
    </div>
  );

  const footerChrome = (
    <div
      className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-[10px]"
      style={{
        borderColor: tokens.borderDivider,
        background: tokens.sidebarBackground,
        color: tokens.mutedText,
      }}
    >
      <span>
        {appearance.footer?.copyright?.trim() || `© 2026 ${siteName}`}
      </span>
      <div className="flex flex-wrap gap-3">
        {(appearance.footer?.columns ?? []).slice(0, 2).map((col, idx) => (
          <span key={idx}>
            <strong style={{ color: tokens.bodyText }}>
              {col.title || `栏目 ${idx + 1}`}
            </strong>
            {col.links.length > 0 ? ` (${col.links.length})` : ""}
          </span>
        ))}
      </div>
    </div>
  );

  const homeBody = (() => {
    if (presetKey === "developer-portal") {
      return (
        <div className="space-y-4 p-4">
          <div
            className="grid gap-3 rounded-lg border p-3.5"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1.15fr 1fr" : "minmax(0,1fr)",
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <div className="space-y-2">
              <div className="text-sm font-semibold">{heroTitle}</div>
              <p className="text-[11px]" style={{ color: tokens.mutedText }}>
                {heroSubtitle}
              </p>
              <div
                className="rounded border px-2.5 py-1.5 font-mono text-[10px]"
                style={{
                  background: codeBg,
                  color: codeText,
                  borderColor: tokens.borderDivider,
                }}
              >
                $ {cliCommand}
              </div>
            </div>
            <div
              className="space-y-1 rounded border p-2.5 font-mono text-[10px]"
              style={{
                background: codeBg,
                color: codeText,
                borderColor: tokens.borderDivider,
              }}
            >
              <div style={{ color: "#2DD4BF" }}>POST /api/v1/publications</div>
              <div>Authorization: Bearer &lt;token&gt;</div>
              <div style={{ color: "#93C5FD" }}>201 Created · ETag</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-[11px]">
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">SDK 与认证接入</div>
              <div style={{ color: tokens.mutedText }}>
                Bearer Token 与签名校验规范
              </div>
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">API 契约清单</div>
              <div style={{ color: tokens.mutedText }}>
                OpenAPI 3.1 端点速查表
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "internal-knowledge") {
      return (
        <div className="space-y-3 p-4">
          <div
            className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <span className="font-semibold">{heroTitle} · 内部工作台</span>
            <span style={{ color: tokens.mutedText }}>检索全部已批准文档</span>
          </div>
          <div
            className="grid gap-2 text-[11px]"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "repeat(4,1fr)" : "repeat(2,1fr)",
            }}
          >
            {["入职引导", "研发规范", "值班手册", "发布审计"].map((item) => (
              <div
                key={item}
                className="rounded border p-2"
                style={{
                  borderColor: tokens.borderDivider,
                  background: tokens.containerBackground,
                }}
              >
                <div className="font-medium">{item}</div>
              </div>
            ))}
          </div>
          <div
            className="grid gap-3 text-[11px]"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1fr 1fr" : "minmax(0,1fr)",
            }}
          >
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="mb-1 font-semibold">空间目录总览</div>
              {sidebarItems.slice(0, 3).map((item) => (
                <div key={item} style={{ color: tokens.bodyLink }}>
                  • {item}
                </div>
              ))}
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="mb-1 font-semibold">近期批准修订</div>
              <div style={{ color: tokens.mutedText }}>
                Rev #14 · 发布策略更新
              </div>
              <div style={{ color: tokens.mutedText }}>
                Rev #12 · 成员权限基线
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "partner-portal") {
      return (
        <div className="space-y-3.5 p-4">
          <div
            className="grid gap-3 rounded-lg border p-3.5"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1.2fr 0.8fr" : "minmax(0,1fr)",
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <div className="space-y-1.5">
              <div className="text-sm font-semibold">{heroTitle}</div>
              <p className="text-[11px]" style={{ color: tokens.mutedText }}>
                {heroSubtitle}
              </p>
              <span
                className="inline-block rounded px-2.5 py-1 text-[10px] font-medium"
                style={{ background: tokens.brandPrimary, color: onBrand }}
              >
                查看交付指南
              </span>
            </div>
            <div
              className="grid grid-cols-2 gap-1.5 rounded border p-2 text-[10px]"
              style={{
                borderColor: tokens.borderDivider,
                background: tokens.pageBackground,
              }}
            >
              <div>
                <div className="font-semibold">12</div>
                <div style={{ color: tokens.mutedText }}>发布文档</div>
              </div>
              <div>
                <div className="font-semibold">4</div>
                <div style={{ color: tokens.mutedText }}>API 端点</div>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-[11px]">
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">渠道集成方案</div>
              <div style={{ color: tokens.mutedText }}>
                标准认证与回调契约说明
              </div>
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">联合交付清单</div>
              <div style={{ color: tokens.mutedText }}>
                环境验收与安全检查项
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "blank") {
      return (
        <div className="space-y-3 p-4 text-xs">
          <div
            className="border-b pb-2"
            style={{ borderColor: tokens.borderDivider }}
          >
            <div className="text-sm font-semibold">{heroTitle}</div>
            <div className="text-[11px]" style={{ color: tokens.mutedText }}>
              极简发丝线目录索引 · 推荐启用「直达首篇文档」
            </div>
          </div>
          {sidebarItems.map((item, idx) => (
            <div
              key={item}
              className="flex items-center justify-between border-b py-1.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <span>
                0{idx + 1}. {item}
              </span>
              <span style={{ color: tokens.bodyLink }}>阅读 →</span>
            </div>
          ))}
        </div>
      );
    }
    // Default: help-center
    return (
      <div className="space-y-3.5 p-4">
        <div
          className="rounded-lg border p-3.5 text-center"
          style={{
            borderColor: tokens.borderDivider,
            background: tokens.containerBackground,
          }}
        >
          <div className="text-sm font-semibold">{heroTitle}</div>
          <p
            className="mx-auto mt-1 max-w-md text-[11px]"
            style={{ color: tokens.mutedText }}
          >
            {heroSubtitle}
          </p>
          <div className="mt-2 flex flex-wrap justify-center gap-1.5">
            {quickTopics.slice(0, 4).map((topic, idx) => (
              <span
                key={idx}
                className="rounded-full border px-2 py-0.5 text-[10px]"
                style={{
                  borderColor: tokens.borderDivider,
                  background: tokens.pageBackground,
                  color: tokens.bodyLink,
                }}
              >
                {topic.label || "话题"}
              </span>
            ))}
          </div>
        </div>
        <div
          className="grid gap-2 text-[11px]"
          style={{
            gridTemplateColumns:
              device === "desktop" ? "repeat(3,1fr)" : "minmax(0,1fr)",
          }}
        >
          {sidebarItems.slice(0, 3).map((item) => (
            <div
              key={item}
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">{item}</div>
              <div className="mt-0.5" style={{ color: tokens.mutedText }}>
                自动派生自发布导航分组
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  })();

  const docBody = (
    <div className="flex min-h-0 flex-1">
      {device === "desktop" && (
        <div
          className="w-40 shrink-0 space-y-1 border-r px-3 py-2 text-xs"
          style={{
            background: tokens.sidebarBackground,
            borderColor: tokens.borderDivider,
          }}
        >
          {sidebarItems.map((item, i) => (
            <div
              key={item}
              className="truncate rounded px-2 py-1"
              style={
                i === 0
                  ? {
                      background: tokens.containerBackground,
                      color: tokens.brandPrimary,
                      fontWeight: 600,
                    }
                  : { color: tokens.mutedText }
              }
            >
              {item}
            </div>
          ))}
        </div>
      )}
      <div className="min-w-0 flex-1 px-4 py-3 text-xs">
        <div
          className="mx-auto space-y-2.5"
          style={{
            maxWidth: appearance.contentWidth === "wide" ? 640 : 500,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold">
              {sidebarItems[0] ?? "用户与角色权限配置指南"}
            </div>
            <span
              className="rounded px-1.5 py-0.5 text-[10px]"
              style={{
                background: tokens.containerBackground,
                color: tokens.mutedText,
              }}
            >
              {appearance.contentWidth === "wide" ? "920px 宽幅" : "760px 标准"}
            </span>
          </div>
          <p style={{ color: tokens.bodyText }}>
            本指南说明组织角色、空间权限与多渠道发布站点的访问控制矩阵。
          </p>
          <div
            className="rounded-r border-l-4 px-3 py-2"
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
              background: codeBg,
              color: codeText,
            }}
          >
            <div>GET /api/v1/projects/{"{projectId}"}</div>
            <div>Authorization: Bearer &lt;token&gt;</div>
          </div>
        </div>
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
  );

  const chrome = (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border"
      style={{
        background: tokens.pageBackground,
        borderColor: tokens.borderDivider,
        color: tokens.bodyText,
      }}
      data-preview-template={presetKey}
      data-preview-mode={mode}
    >
      {announcementBar}
      {headerChrome}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {effectivePage === "home" ? homeBody : docBody}
        {footerChrome}
      </div>
    </div>
  );

  if (device === "desktop") {
    if (expanded) {
      return (
        <div
          className="h-[640px] w-full overflow-hidden rounded-xl border border-border"
          data-testid="theme-preview-expanded-desktop"
        >
          {chrome}
        </div>
      );
    }
    return (
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="h-[462px] w-full overflow-hidden">
          <div
            style={{
              width: "166.67%",
              height: 770,
              transform: "scale(0.6)",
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
  if (expanded) {
    return (
      <div className="flex justify-center overflow-hidden rounded-xl border border-border py-4">
        <div
          className="h-[640px] overflow-hidden"
          style={{ width: 390 }}
          data-testid="theme-preview-expanded-mobile"
        >
          {chrome}
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-center overflow-hidden rounded-xl border border-border py-4">
      <div
        className="h-[540px] overflow-hidden"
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
