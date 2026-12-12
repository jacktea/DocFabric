import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Button,
  ConsoleIcon,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
import { CopyableId, StatusBadge } from "../../patterns/index.ts";
import type { Tagged } from "../../../services/editorService.ts";
import type {
  Site,
  SiteThemeResolutionV2,
  ThemeTokenOverrides,
  ThemeTokenSet,
} from "../../../services/siteService.ts";
import {
  THEME_TOKEN_LABELS,
  THEME_TOKEN_KEYS,
  appearanceDiffItems,
  normalizeSiteAppearance,
  themeContrastReport,
  themeContrastSummary,
  type SiteAppearance,
} from "../siteTheme.ts";
import { formatSnapshotPrefix } from "../sitePublications.ts";
import { ThemePreview } from "./ThemePreview.tsx";

const levelText: Record<string, string> = {
  ok: "良好",
  warn: "偏弱",
  fail: "不足",
};

export interface SiteThemePreviewColumnProps {
  site: Tagged<Site>;
  resolution: SiteThemeResolutionV2;
  busy: boolean;
  canEdit: boolean;
  device: "desktop" | "mobile";
  setDevice: Dispatch<SetStateAction<"desktop" | "mobile">>;
  previewMode: "light" | "dark";
  setPreviewMode: Dispatch<SetStateAction<"light" | "dark">>;
  previewPage: "home" | "doc";
  setPreviewPage: Dispatch<SetStateAction<"home" | "doc">>;
  draftPresetKey: string;
  activePreset: { zhLabel: string; defaultSubtitle: string };
  draftAppearance: SiteAppearance;
  previewTokens: ThemeTokenSet;
  localTokens: ThemeTokenSet;
  localContrast: ReturnType<typeof themeContrastReport>;
  summary: ReturnType<typeof themeContrastSummary>;
  activeTokens: ThemeTokenSet | null | undefined;
  unpublishedColorDiffs: (typeof THEME_TOKEN_KEYS)[number][];
  unpublishedAppearanceDiffs: ReturnType<typeof appearanceDiffItems>;
  totalUnpublishedCount: number;
  navLabels: string[];
  boundAssets: Partial<
    Record<
      "logoAssetId" | "darkLogoAssetId" | "faviconAssetId",
      { previewDataUrl?: string }
    >
  >;
  expandTriggerRef: RefObject<HTMLButtonElement | null>;
  expandedPreviewOpen: boolean;
  setExpandedPreviewOpen: Dispatch<SetStateAction<boolean>>;
  setDraftAppearance: Dispatch<SetStateAction<SiteAppearance | null>>;
  setDraftOverrides: Dispatch<SetStateAction<ThemeTokenOverrides | null>>;
  setMessage: Dispatch<SetStateAction<string>>;
}

export function SiteThemePreviewColumn(props: SiteThemePreviewColumnProps) {
  const {
    site,
    resolution,
    busy,
    canEdit,
    device,
    setDevice,
    previewMode,
    setPreviewMode,
    previewPage,
    setPreviewPage,
    draftPresetKey,
    activePreset,
    draftAppearance,
    previewTokens,
    localTokens,
    localContrast,
    summary,
    activeTokens,
    unpublishedColorDiffs,
    unpublishedAppearanceDiffs,
    totalUnpublishedCount,
    navLabels,
    boundAssets,
    expandTriggerRef,
    expandedPreviewOpen,
    setExpandedPreviewOpen,
    setDraftAppearance,
    setDraftOverrides,
    setMessage,
  } = props;
  return (
    <>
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
                    {["前景令牌", "背景令牌", "对比度", "提示"].map((head) => (
                      <TableHead key={head}>{head}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {localContrast.map((check) => (
                    <TableRow key={`${check.foreground}/${check.background}`}>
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
                            ? formatSnapshotPrefix(resolution.activeSnapshotNo)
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
                !canEdit || busy || !activeTokens || totalUnpublishedCount === 0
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
                  <dt className="font-medium text-foreground">{diff.label}</dt>
                  <dd className="mt-1 text-secondary-foreground">
                    线上 {diff.activeValue} → 草稿 {diff.draftValue}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </div>
    </>
  );
}
