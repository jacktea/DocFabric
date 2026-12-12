import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from "@docfabric/ui";
import { AssetPickerModal } from "../../assets/AssetPickerModal.tsx";
import {
  ConfirmAction,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
} from "../../patterns/index.ts";
import type { AssetService } from "../../../services/assetService.ts";
import type { Tagged } from "../../../services/editorService.ts";
import type { Site } from "../../../services/siteService.ts";
import {
  SITE_TEMPLATE_CATALOG,
  overriddenCount,
  themePresetLabel,
  type SiteAppearance,
  type SiteTemplateKey,
  type ThemeTokenSet,
} from "../siteTheme.ts";
import { ThemePreview } from "./ThemePreview.tsx";

type AssetSlotKey = "logoAssetId" | "darkLogoAssetId" | "faviconAssetId";
type BoundAssetInfo = { previewDataUrl?: string };
type SiteThemeOverrides = Parameters<typeof overriddenCount>[0];

export interface SiteThemeDialogProps {
  site: Tagged<Site>;
  expandedPreviewOpen: boolean;
  setExpandedPreviewOpen: Dispatch<SetStateAction<boolean>>;
  pendingTemplateSwitch: SiteTemplateKey | null;
  setPendingTemplateSwitch: Dispatch<SetStateAction<SiteTemplateKey | null>>;
  reloadConfirmOpen: boolean;
  setReloadConfirmOpen: Dispatch<SetStateAction<boolean>>;
  pickerSlot: AssetSlotKey | null;
  setPickerSlot: Dispatch<SetStateAction<AssetSlotKey | null>>;
  expandTriggerRef: RefObject<HTMLButtonElement | null>;
  device: "desktop" | "mobile";
  setDevice: Dispatch<SetStateAction<"desktop" | "mobile">>;
  previewMode: "light" | "dark";
  setPreviewMode: Dispatch<SetStateAction<"light" | "dark">>;
  previewPage: "home" | "doc";
  setPreviewPage: Dispatch<SetStateAction<"home" | "doc">>;
  draftPresetKey: string;
  activePreset: { zhLabel: string; defaultSubtitle: string };
  draftAppearance: SiteAppearance;
  draftOverrides: SiteThemeOverrides;
  previewTokens: ThemeTokenSet;
  navLabels: string[];
  boundAssets: Partial<Record<AssetSlotKey, BoundAssetInfo>>;
  assetsClient: AssetService;
  commitTemplateSwitch: (
    nextKey: SiteTemplateKey,
    resetOverrides: boolean,
  ) => void;
  patchAppearance: (
    updater: (current: SiteAppearance) => SiteAppearance,
  ) => void;
  load: () => Promise<void> | void;
}

export function SiteThemeDialogs(props: SiteThemeDialogProps) {
  const {
    site,
    expandedPreviewOpen,
    setExpandedPreviewOpen,
    pendingTemplateSwitch,
    setPendingTemplateSwitch,
    reloadConfirmOpen,
    setReloadConfirmOpen,
    pickerSlot,
    setPickerSlot,
    expandTriggerRef,
    device,
    setDevice,
    previewMode,
    setPreviewMode,
    previewPage,
    setPreviewPage,
    draftPresetKey,
    activePreset,
    draftAppearance,
    draftOverrides,
    previewTokens,
    navLabels,
    boundAssets,
    assetsClient,
    commitTemplateSwitch,
    patchAppearance,
    load,
  } = props;
  return (
    <>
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
    </>
  );
}
