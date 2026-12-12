import {
  SITE_TEMPLATE_CATALOG,
  SITE_TEMPLATE_KEYS,
  type SiteTemplateKey,
} from "../siteTheme.ts";
import { StatusBadge } from "../../patterns/index.ts";
import { TemplateMiniSchematic } from "./TemplateMiniSchematic.tsx";

export function SiteThemeTemplatePicker({
  draftPresetKey,
  busy,
  canEdit,
  onSelectTemplate,
}: {
  draftPresetKey: string;
  busy: boolean;
  canEdit: boolean;
  onSelectTemplate: (key: SiteTemplateKey) => void;
}) {
  return (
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
              onClick={() => onSelectTemplate(key)}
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
                {isSelected && <StatusBadge tone="accent">当前</StatusBadge>}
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
  );
}
