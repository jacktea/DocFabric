import type { SiteTemplateKey } from "../siteTheme.ts";
import { SITE_TEMPLATE_CATALOG } from "../siteTheme.ts";

/** 模板卡片内的极简结构示意图（仅用于管理端模板选择卡片，不混入 ThemePreview）。 */
export function TemplateMiniSchematic({
  presetKey,
}: {
  presetKey: SiteTemplateKey;
}) {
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
