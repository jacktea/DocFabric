import type { components } from "@docfabric/core-client";

type Schemas = components["schemas"];
export type ThemeColor = Schemas["ThemeColor"];
export type ThemeTokenOverrides = Schemas["ThemeTokenOverrides"];
export type ThemeTokenSet = Schemas["ThemeTokenSet"];
export type ThemeContrastCheck = Schemas["ThemeContrastCheck"];
export type ThemeContrastLevel = Schemas["ThemeContrastLevel"];
export type ThemePreset = Schemas["ThemePreset"];
export type SiteAppearance = Schemas["SiteAppearance"];
export type SiteColorMode = Schemas["SiteColorMode"];
export type SiteHomeMode = Schemas["SiteHomeMode"];
export type SiteContentWidth = Schemas["SiteContentWidth"];
export type SiteAppearanceLink = Schemas["SiteAppearanceLink"];
export type SiteAppearanceAnnouncement = Schemas["SiteAppearanceAnnouncement"];
export type SiteAppearanceHero = Schemas["SiteAppearanceHero"];
export type SiteAppearanceFooter = Schemas["SiteAppearanceFooter"];
export type SiteAppearanceFooterColumn = Schemas["SiteAppearanceFooterColumn"];

/** Closed presentation-token set (P3-T004). There is deliberately no escape
 * hatch: no arbitrary tokens, no custom CSS/JS, no theme marketplace. */
export const THEME_TOKEN_KEYS = [
  "brandPrimary",
  "pageBackground",
  "bodyText",
  "bodyLink",
  "sidebarBackground",
  "mutedText",
  "borderDivider",
  "containerBackground",
] as const;
export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];

export const THEME_TOKEN_LABELS: Record<ThemeTokenKey, string> = {
  brandPrimary: "品牌主色",
  pageBackground: "页面主背景",
  bodyText: "正文文字",
  bodyLink: "正文链接色",
  sidebarBackground: "左侧导航背景",
  mutedText: "弱化文字",
  borderDivider: "轻量边框分割线",
  containerBackground: "浅色容器背景",
};

/** Fallback baseline used only when a Site carries an unrecognized legacy
 * `themePreset` (matching backend `themeBaseline`). */
export const THEME_BASELINE: Record<ThemeTokenKey, ThemeColor | ""> = {
  brandPrimary: "#4338CA",
  pageBackground: "#FFFFFF",
  bodyText: "#1E293B",
  bodyLink: "",
  sidebarBackground: "#F8FAFC",
  mutedText: "#64748B",
  borderDivider: "#E2E8F0",
  containerBackground: "#F1F5F9",
};

/** Dark fallback baseline for unrecognized presets (matching backend `darkThemeBaseline`). */
export const DARK_THEME_BASELINE: Record<ThemeTokenKey, ThemeColor | ""> = {
  brandPrimary: "#818CF8",
  pageBackground: "#0E0E11",
  bodyText: "#F4F4F5",
  bodyLink: "",
  sidebarBackground: "#15151A",
  mutedText: "#A1A1AA",
  borderDivider: "#2E2E38",
  containerBackground: "#15151A",
};

export const SITE_TEMPLATE_KEYS = [
  "help-center",
  "developer-portal",
  "internal-knowledge",
  "partner-portal",
  "blank",
] as const;
export type SiteTemplateKey = (typeof SITE_TEMPLATE_KEYS)[number];

export interface SiteTemplateDefinition {
  key: SiteTemplateKey;
  label: string;
  zhLabel: string;
  defaultSubtitle: string;
  description: string;
  structureHint: string;
  recommendedHomeMode: SiteHomeMode;
  recommendedWidth: SiteContentWidth;
  lightTokens: ThemeTokenSet;
  darkTokens: ThemeTokenSet;
}

/** Five dual-mode template definitions mirrored 1:1 with backend `site_theme.go`.
 * When `SiteThemeResolutionV2.preset` arrives for the active preset, its server
 * fields override the local entry so the backend remains the single source of truth. */
export const SITE_TEMPLATE_CATALOG: Record<
  SiteTemplateKey,
  SiteTemplateDefinition
> = {
  "help-center": {
    key: "help-center",
    label: "Help Center",
    zhLabel: "帮助中心",
    defaultSubtitle: "帮助中心",
    description: "点阵搜索 Hero、快捷话题芯片、3 列主题卡片与精选 FAQ 手风琴。",
    structureHint: "居中搜索 Hero · 3 列主题卡 · FAQ 手风琴",
    recommendedHomeMode: "portal",
    recommendedWidth: "standard",
    lightTokens: {
      brandPrimary: "#2563EB",
      pageBackground: "#FFFFFF",
      bodyText: "#0F172A",
      bodyLink: "#2563EB",
      sidebarBackground: "#F8FAFC",
      mutedText: "#5B6B82",
      borderDivider: "#E2E8F0",
      containerBackground: "#F8FAFC",
    },
    darkTokens: {
      brandPrimary: "#60A5FA",
      pageBackground: "#0B0F17",
      bodyText: "#F1F5F9",
      bodyLink: "#60A5FA",
      sidebarBackground: "#111827",
      mutedText: "#94A3B8",
      borderDivider: "#263246",
      containerBackground: "#111827",
    },
  },
  "developer-portal": {
    key: "developer-portal",
    label: "Developer Portal",
    zhLabel: "开发者门户",
    defaultSubtitle: "开发者文档",
    description:
      "工程双栏 Hero（含 CLI 速启条与实时 API 速查）、指南网格与 API 契约表。",
    structureHint: "双栏工程 Hero + CLI · 实时 API 速查 · 宽幅正文",
    recommendedHomeMode: "portal",
    recommendedWidth: "wide",
    lightTokens: {
      brandPrimary: "#0F766E",
      pageBackground: "#FFFFFF",
      bodyText: "#0F172A",
      bodyLink: "#0F766E",
      sidebarBackground: "#F7F9FA",
      mutedText: "#5A697D",
      borderDivider: "#DCE3E8",
      containerBackground: "#F7F9FA",
    },
    darkTokens: {
      brandPrimary: "#2DD4BF",
      pageBackground: "#090D11",
      bodyText: "#EDF2F7",
      bodyLink: "#2DD4BF",
      sidebarBackground: "#0F141B",
      mutedText: "#93A3B8",
      borderDivider: "#25303F",
      containerBackground: "#0F141B",
    },
  },
  "internal-knowledge": {
    key: "internal-knowledge",
    label: "Internal Knowledge",
    zhLabel: "内部知识库",
    defaultSubtitle: "内部知识库",
    description:
      "去营销 Hero 的高密度工作台：快捷检索、常用入口、空间目录树与近期修订。",
    structureHint: "工作台顶条 · 4 列常用入口 · 空间目录与修订表",
    recommendedHomeMode: "portal",
    recommendedWidth: "standard",
    lightTokens: {
      brandPrimary: "#4338CA",
      pageBackground: "#FFFFFF",
      bodyText: "#18181B",
      bodyLink: "#4338CA",
      sidebarBackground: "#FAFAFA",
      mutedText: "#5F5F69",
      borderDivider: "#E4E4E7",
      containerBackground: "#FAFAFA",
    },
    darkTokens: {
      brandPrimary: "#818CF8",
      pageBackground: "#0E0E11",
      bodyText: "#F4F4F5",
      bodyLink: "#818CF8",
      sidebarBackground: "#15151A",
      mutedText: "#A1A1AA",
      borderDivider: "#2E2E38",
      containerBackground: "#15151A",
    },
  },
  "partner-portal": {
    key: "partner-portal",
    label: "Partner Portal",
    zhLabel: "合作伙伴门户",
    defaultSubtitle: "合作伙伴门户",
    description:
      "松青色商务分栏 Hero（含快照交付资源统计卡）与合作场景双列大卡。",
    structureHint: "商务分栏 Hero · 资源统计卡 · 2 列合作场景",
    recommendedHomeMode: "portal",
    recommendedWidth: "standard",
    lightTokens: {
      brandPrimary: "#15614B",
      pageBackground: "#FCFCFB",
      bodyText: "#1A2421",
      bodyLink: "#15614B",
      sidebarBackground: "#F4F6F4",
      mutedText: "#52645D",
      borderDivider: "#DCE3DF",
      containerBackground: "#F4F6F4",
    },
    darkTokens: {
      brandPrimary: "#34D399",
      pageBackground: "#0C1210",
      bodyText: "#ECF3F0",
      bodyLink: "#34D399",
      sidebarBackground: "#121B18",
      mutedText: "#91AAA0",
      borderDivider: "#293A34",
      containerBackground: "#121B18",
    },
  },
  blank: {
    key: "blank",
    label: "Blank Site",
    zhLabel: "极简空白",
    defaultSubtitle: "文档",
    description:
      "极简黑白灰与 1px 发丝线目录索引，默认直达首篇文档，适合纯粹阅读。",
    structureHint: "极简发丝线索引 · 推荐直达首篇文档",
    recommendedHomeMode: "first-doc",
    recommendedWidth: "standard",
    lightTokens: {
      brandPrimary: "#111827",
      pageBackground: "#FFFFFF",
      bodyText: "#111827",
      bodyLink: "#111827",
      sidebarBackground: "#FFFFFF",
      mutedText: "#59606D",
      borderDivider: "#E5E7EB",
      containerBackground: "#FFFFFF",
    },
    darkTokens: {
      brandPrimary: "#F4F4F5",
      pageBackground: "#0A0A0A",
      bodyText: "#F4F4F5",
      bodyLink: "#F4F4F5",
      sidebarBackground: "#111111",
      mutedText: "#9CA3AF",
      borderDivider: "#262626",
      containerBackground: "#111111",
    },
  },
};

export const THEME_PRESET_LABELS: Record<string, string> = {
  "help-center": "Help Center",
  "developer-portal": "Developer Portal",
  "internal-knowledge": "Internal Knowledge",
  "partner-portal": "Partner Portal",
  blank: "Blank Site",
};

export const THEME_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

export const SAFE_APPEARANCE_URL_PATTERN =
  /^(?:\/$|\/[^/\s\u0000-\u001f\u007f<>"\\][^\s\u0000-\u001f\u007f<>"\\]*|https?:\/\/[^\s\u0000-\u001f\u007f<>"\\]+)$/;

export const SAFE_APPEARANCE_IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "image/x-icon",
]);

/** @param {string} key */
export function themePresetLabel(key: string): string {
  return THEME_PRESET_LABELS[key] ?? key;
}

export function isKnownTemplateKey(key: string): key is SiteTemplateKey {
  return Object.prototype.hasOwnProperty.call(SITE_TEMPLATE_CATALOG, key);
}

export interface ResolvedTemplatePreset {
  key: string;
  label: string;
  zhLabel: string;
  defaultSubtitle: string;
  description: string;
  structureHint: string;
  recognized: boolean;
  recommendedHomeMode: SiteHomeMode;
  recommendedWidth: SiteContentWidth;
  lightTokens: ThemeTokenSet;
  darkTokens: ThemeTokenSet;
}

/** Resolve dual-mode preset tokens & recommended defaults for `key`, preferring
 * server-returned `ThemePreset` values when `serverPreset?.key === key`. */
export function resolveTemplatePreset(
  key: string,
  serverPreset?: ThemePreset | null,
): ResolvedTemplatePreset {
  const catalog = isKnownTemplateKey(key) ? SITE_TEMPLATE_CATALOG[key] : null;
  const matchServer =
    serverPreset && serverPreset.key === key ? serverPreset : undefined;
  const fallbackLight = presetThemeTokens(THEME_BASELINE);
  const fallbackDark = presetThemeTokens(DARK_THEME_BASELINE);
  return {
    key,
    label: matchServer?.label ?? catalog?.label ?? key,
    zhLabel: catalog?.zhLabel ?? key,
    defaultSubtitle: catalog?.defaultSubtitle ?? "文档中心",
    description:
      matchServer?.description ??
      catalog?.description ??
      "未识别的旧预设，按冻结基线呈现。",
    structureHint: catalog?.structureHint ?? "通用三栏阅读布局",
    recognized: matchServer ? matchServer.recognized : Boolean(catalog),
    recommendedHomeMode:
      matchServer?.recommendedHomeMode ??
      catalog?.recommendedHomeMode ??
      "portal",
    recommendedWidth:
      matchServer?.recommendedWidth ?? catalog?.recommendedWidth ?? "standard",
    lightTokens:
      matchServer?.lightTokens ??
      matchServer?.tokens ??
      catalog?.lightTokens ??
      fallbackLight,
    darkTokens: matchServer?.darkTokens ?? catalog?.darkTokens ?? fallbackDark,
  };
}

/** Resolve overrides over a preset: every token falls back to its preset
 * default and an unset bodyLink follows the effective brand primary. */
export function effectiveThemeTokens(
  overrides: ThemeTokenOverrides,
  preset:
    Record<ThemeTokenKey, ThemeColor | ""> | ThemeTokenSet = THEME_BASELINE,
): ThemeTokenSet {
  const pick = (
    value: ThemeColor | null | undefined,
    fallback: ThemeColor,
  ): ThemeColor => (value === null || value === undefined ? fallback : value);
  const brand = pick(overrides.brandPrimary, preset.brandPrimary as ThemeColor);
  return {
    brandPrimary: brand,
    pageBackground: pick(
      overrides.pageBackground,
      preset.pageBackground as ThemeColor,
    ),
    bodyText: pick(overrides.bodyText, preset.bodyText as ThemeColor),
    bodyLink: pick(overrides.bodyLink, brand),
    sidebarBackground: pick(
      overrides.sidebarBackground,
      preset.sidebarBackground as ThemeColor,
    ),
    mutedText: pick(overrides.mutedText, preset.mutedText as ThemeColor),
    borderDivider: pick(
      overrides.borderDivider,
      preset.borderDivider as ThemeColor,
    ),
    containerBackground: pick(
      overrides.containerBackground,
      preset.containerBackground as ThemeColor,
    ),
  };
}

/** Preset defaults with the follow-brand rule already resolved. */
export function presetThemeTokens(
  preset:
    Record<ThemeTokenKey, ThemeColor | ""> | ThemeTokenSet = THEME_BASELINE,
): ThemeTokenSet {
  return effectiveThemeTokens(emptyOverrides(), preset);
}

/** WCAG relative luminance; channels are sRGB bytes at hex offsets 1-2, 3-4, 5-6. @param {string} hex */
export function themeLuminance(hex: string): number {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16) / 255;
    return value <= 0.03928
      ? value / 12.92
      : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Two-decimal rounded WCAG contrast ratio, matching the server exactly. */
export function themeRatio(foreground: string, background: string): number {
  const a = themeLuminance(foreground);
  const b = themeLuminance(background);
  const [light, dark] = a >= b ? [a, b] : [b, a];
  return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100;
}

export function themeContrastLevel(ratio: number): ThemeContrastLevel {
  if (ratio >= 4.5) return "ok";
  return ratio >= 3 ? "warn" : "fail";
}

function parseHexRGB(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function formatHexRGB(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((channel) =>
        Math.max(0, Math.min(255, Math.round(channel)))
          .toString(16)
          .padStart(2, "0")
          .toUpperCase(),
      )
      .join("")
  );
}

/** Mirrors backend `ensureDarkContrast`: deterministically mixes customHex toward
 * `towardHex` until WCAG contrast against both dark surfaces reaches `minRatio`. */
export function ensureDarkContrast(
  customHex: string,
  containerBg: string,
  pageBg: string,
  towardHex: string,
  minRatio = 4.5,
): string {
  if (!THEME_HEX_PATTERN.test(customHex)) return towardHex;
  const [r0, g0, b0] = parseHexRGB(customHex);
  const upper = formatHexRGB(r0, g0, b0);
  if (
    themeRatio(upper, containerBg) >= minRatio &&
    themeRatio(upper, pageBg) >= minRatio
  ) {
    return upper;
  }
  const [r1, g1, b1] = parseHexRGB(towardHex);
  const steps = 40;
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    const candidate = formatHexRGB(
      r0 + (r1 - r0) * t,
      g0 + (g1 - g0) * t,
      b0 + (b1 - b0) * t,
    );
    if (
      themeRatio(candidate, containerBg) >= minRatio &&
      themeRatio(candidate, pageBg) >= minRatio
    ) {
      return candidate;
    }
  }
  return formatHexRGB(r1, g1, b1);
}

/** Mirrors backend `effectiveDarkThemeTokens`: keeps 6 surface/text/border tokens
 * pinned to the template's tuned dark palette and lifts custom brandPrimary /
 * bodyLink overrides to >= 4.5:1 on dark surfaces. */
export function effectiveDarkThemeTokens(
  overrides: ThemeTokenOverrides,
  darkPreset: ThemeTokenSet,
): ThemeTokenSet {
  let brand = darkPreset.brandPrimary;
  if (
    overrides.brandPrimary &&
    THEME_HEX_PATTERN.test(overrides.brandPrimary)
  ) {
    brand = ensureDarkContrast(
      overrides.brandPrimary,
      darkPreset.containerBackground,
      darkPreset.pageBackground,
      darkPreset.bodyText,
      4.5,
    );
  }
  let link = brand;
  if (overrides.bodyLink && THEME_HEX_PATTERN.test(overrides.bodyLink)) {
    link = ensureDarkContrast(
      overrides.bodyLink,
      darkPreset.containerBackground,
      darkPreset.pageBackground,
      darkPreset.bodyText,
      4.5,
    );
  }
  return {
    brandPrimary: brand,
    pageBackground: darkPreset.pageBackground,
    bodyText: darkPreset.bodyText,
    bodyLink: link,
    sidebarBackground: darkPreset.sidebarBackground,
    mutedText: darkPreset.mutedText,
    borderDivider: darkPreset.borderDivider,
    containerBackground: darkPreset.containerBackground,
  };
}

export function bestOnSolidColor(
  brandHex: string,
  darkFallback = "#090D11",
): string {
  if (!THEME_HEX_PATTERN.test(brandHex)) return "#FFFFFF";
  return themeRatio(brandHex, "#FFFFFF") >= themeRatio(brandHex, darkFallback)
    ? "#FFFFFF"
    : darkFallback;
}

/** Fixed advisory pair list, mirrored from the contract. */
export const THEME_CONTRAST_PAIRS: [ThemeTokenKey, ThemeTokenKey][] = [
  ["bodyText", "pageBackground"],
  ["bodyLink", "pageBackground"],
  ["mutedText", "pageBackground"],
  ["brandPrimary", "pageBackground"],
  ["bodyText", "sidebarBackground"],
  ["mutedText", "sidebarBackground"],
];

export function themeContrastReport(
  tokens: ThemeTokenSet,
): ThemeContrastCheck[] {
  return THEME_CONTRAST_PAIRS.map(([foreground, background]) => {
    const ratio = themeRatio(tokens[foreground], tokens[background]);
    return { foreground, background, ratio, level: themeContrastLevel(ratio) };
  });
}

/** @param {ThemeTokenOverrides} overrides */
export function overriddenCount(overrides: ThemeTokenOverrides): number {
  return THEME_TOKEN_KEYS.filter(
    (key) => overrides[key] !== null && overrides[key] !== undefined,
  ).length;
}

export function overridesEqual(
  a: ThemeTokenOverrides,
  b: ThemeTokenOverrides,
): boolean {
  return THEME_TOKEN_KEYS.every((key) => a[key] === b[key]);
}

/** @param {ThemeTokenOverrides} overrides */
export function emptyOverrides(): ThemeTokenOverrides {
  return {
    brandPrimary: null,
    pageBackground: null,
    bodyText: null,
    bodyLink: null,
    sidebarBackground: null,
    mutedText: null,
    borderDivider: null,
    containerBackground: null,
  };
}

export function themeContrastSummary(report: ThemeContrastCheck[]): {
  label: string;
  tone: "ok" | "warn" | "fail";
} {
  const fail = report.filter((c) => c.level === "fail").length;
  const warn = report.filter((c) => c.level === "warn").length;
  if (fail > 0) return { label: `对比度提示：${fail} 项不足`, tone: "fail" };
  if (warn > 0) return { label: `对比度提示：${warn} 项偏弱`, tone: "warn" };
  // The weakest passing pair is the binding figure, so it is the one shown.
  const weakest = Math.min(...report.map((c) => c.ratio));
  return {
    label: `对比度检查良好 ${weakest.toFixed(2).replace(/\.?0+$/, "")}:1`,
    tone: "ok",
  };
}

/* ------------------------------------------------------------------------- */
/* Controlled SiteAppearance defaults, normalization, validation & diffs     */
/* ------------------------------------------------------------------------- */

export function defaultSiteAppearance(
  presetKey: string,
  serverPreset?: ThemePreset | null,
): SiteAppearance {
  const resolved = resolveTemplatePreset(presetKey, serverPreset);
  return {
    colorMode: "light",
    homeMode: resolved.recommendedHomeMode,
    contentWidth: resolved.recommendedWidth,
    brandSubtitle: null,
    logoAssetId: null,
    darkLogoAssetId: null,
    faviconAssetId: null,
    announcement: null,
    hero: null,
    headerLinks: [],
    footer: null,
  };
}

function normalizeNullStr(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  return val === "" ? null : val;
}

function normalizeLinkList(
  links: readonly SiteAppearanceLink[] | undefined | null,
): SiteAppearanceLink[] {
  return (links ?? []).map((item) => ({
    label: item.label ?? "",
    url: item.url ?? "",
  }));
}

export function normalizeSiteAppearance(
  raw: SiteAppearance | null | undefined,
  presetKey: string,
  serverPreset?: ThemePreset | null,
): SiteAppearance {
  const defaults = defaultSiteAppearance(presetKey, serverPreset);
  if (!raw) return defaults;
  const ann = raw.announcement
    ? {
        enabled: Boolean(raw.announcement.enabled),
        text: raw.announcement.text ?? "",
        linkLabel: normalizeNullStr(raw.announcement.linkLabel),
        linkUrl: normalizeNullStr(raw.announcement.linkUrl),
      }
    : null;
  const hasAnnouncement =
    ann !== null &&
    (ann.enabled ||
      ann.text.trim() !== "" ||
      ann.linkLabel !== null ||
      ann.linkUrl !== null);

  const heroTitle = normalizeNullStr(raw.hero?.title);
  const heroSubtitle = normalizeNullStr(raw.hero?.subtitle);
  const heroCli = normalizeNullStr(raw.hero?.cliCommand);
  const heroTopics = normalizeLinkList(raw.hero?.quickTopics);
  const hasHero =
    heroTitle !== null ||
    heroSubtitle !== null ||
    heroCli !== null ||
    heroTopics.length > 0;

  const footerCopyright = normalizeNullStr(raw.footer?.copyright);
  const footerColumns = (raw.footer?.columns ?? []).map((col) => ({
    title: col.title ?? "",
    links: normalizeLinkList(col.links),
  }));
  const hasFooter = footerCopyright !== null || footerColumns.length > 0;

  return {
    colorMode: raw.colorMode ?? defaults.colorMode,
    homeMode: raw.homeMode ?? defaults.homeMode,
    contentWidth: raw.contentWidth ?? defaults.contentWidth,
    brandSubtitle: normalizeNullStr(raw.brandSubtitle),
    logoAssetId: normalizeNullStr(raw.logoAssetId),
    darkLogoAssetId: normalizeNullStr(raw.darkLogoAssetId),
    faviconAssetId: normalizeNullStr(raw.faviconAssetId),
    announcement: hasAnnouncement ? ann : null,
    hero: hasHero
      ? {
          title: heroTitle,
          subtitle: heroSubtitle,
          cliCommand: heroCli,
          quickTopics: heroTopics,
        }
      : null,
    headerLinks: normalizeLinkList(raw.headerLinks),
    footer: hasFooter
      ? {
          copyright: footerCopyright,
          columns: footerColumns,
        }
      : null,
  };
}

/** Compact payload sent to PUT /sites/{siteId}/theme; omits empty sub-objects as null. */
export function appearanceForSave(
  raw: SiteAppearance,
  presetKey: string,
): SiteAppearance {
  const normalized = normalizeSiteAppearance(raw, presetKey);
  return {
    colorMode: normalized.colorMode,
    homeMode: normalized.homeMode,
    contentWidth: normalized.contentWidth,
    brandSubtitle: normalized.brandSubtitle ?? null,
    logoAssetId: normalized.logoAssetId ?? null,
    darkLogoAssetId: normalized.darkLogoAssetId ?? null,
    faviconAssetId: normalized.faviconAssetId ?? null,
    announcement: normalized.announcement
      ? {
          enabled: normalized.announcement.enabled,
          text: normalized.announcement.text.trim(),
          linkLabel: normalized.announcement.linkLabel?.trim() || null,
          linkUrl: normalized.announcement.linkUrl?.trim() || null,
        }
      : null,
    hero: normalized.hero
      ? {
          title: normalized.hero.title?.trim() || null,
          subtitle: normalized.hero.subtitle?.trim() || null,
          cliCommand: normalized.hero.cliCommand?.trim() || null,
          quickTopics: (normalized.hero.quickTopics ?? []).map((l) => ({
            label: l.label.trim(),
            url: l.url.trim(),
          })),
        }
      : null,
    headerLinks: (normalized.headerLinks ?? []).map((l) => ({
      label: l.label.trim(),
      url: l.url.trim(),
    })),
    footer: normalized.footer
      ? {
          copyright: normalized.footer.copyright?.trim() || null,
          columns: (normalized.footer.columns ?? []).map((col) => ({
            title: col.title.trim(),
            links: col.links.map((l) => ({
              label: l.label.trim(),
              url: l.url.trim(),
            })),
          })),
        }
      : null,
  };
}

export function appearanceEqual(
  a: SiteAppearance | null | undefined,
  b: SiteAppearance | null | undefined,
  presetKey = "help-center",
): boolean {
  return (
    JSON.stringify(normalizeSiteAppearance(a, presetKey)) ===
    JSON.stringify(normalizeSiteAppearance(b, presetKey))
  );
}

export function isSafeAppearanceUrl(raw: string): boolean {
  const len = [...raw].length;
  if (len < 1 || len > 2048) return false;
  if (!SAFE_APPEARANCE_URL_PATTERN.test(raw)) return false;
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    try {
      const parsed = new URL(raw);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname.length > 0
      );
    } catch {
      return false;
    }
  }
  return true;
}

export interface SiteThemeValidationResult {
  valid: boolean;
  fieldErrors: Record<string, string>;
  summary: string[];
}

function runeLength(value: string): number {
  return [...value].length;
}

export function validateSiteThemeDraft(
  overrides: ThemeTokenOverrides,
  appearance: SiteAppearance,
): SiteThemeValidationResult {
  const fieldErrors: Record<string, string> = {};
  const summary: string[] = [];
  const addError = (key: string, message: string) => {
    fieldErrors[key] = message;
    summary.push(message);
  };

  for (const key of THEME_TOKEN_KEYS) {
    const color = overrides[key];
    if (
      color !== null &&
      color !== undefined &&
      !THEME_HEX_PATTERN.test(color)
    ) {
      addError(
        `overrides.${key}`,
        `${THEME_TOKEN_LABELS[key]}须为 #RRGGBB 六位十六进制颜色。`,
      );
    }
  }

  if (appearance.brandSubtitle && runeLength(appearance.brandSubtitle) > 60) {
    addError("brandSubtitle", "品牌副标题不能超过 60 个字符。");
  }

  if (appearance.announcement) {
    const ann = appearance.announcement;
    if (ann.enabled && ann.text.trim() === "") {
      addError("announcement.text", "启用公告条时必须填写公告文案。");
    } else if (runeLength(ann.text) > 160) {
      addError("announcement.text", "公告文案不能超过 160 个字符。");
    }
    if (ann.linkLabel && runeLength(ann.linkLabel) > 40) {
      addError("announcement.linkLabel", "公告链接文字不能超过 40 个字符。");
    }
    if (ann.linkUrl && ann.linkUrl.trim() !== "") {
      if (!isSafeAppearanceUrl(ann.linkUrl.trim())) {
        addError(
          "announcement.linkUrl",
          "公告链接仅允许站内 / 相对路径或 http(s):// 地址。",
        );
      }
    }
  }

  if (appearance.hero) {
    const hero = appearance.hero;
    if (hero.title && runeLength(hero.title) > 100) {
      addError("hero.title", "Hero 主标题不能超过 100 个字符。");
    }
    if (hero.subtitle && runeLength(hero.subtitle) > 240) {
      addError("hero.subtitle", "Hero 副标题不能超过 240 个字符。");
    }
    if (hero.cliCommand && runeLength(hero.cliCommand) > 160) {
      addError("hero.cliCommand", "CLI 命令条不能超过 160 个字符。");
    }
    const topics = hero.quickTopics ?? [];
    if (topics.length > 6) {
      addError("hero.quickTopics", "快捷话题最多配置 6 项。");
    }
    topics.forEach((topic, i) => {
      const labelLen = runeLength(topic.label.trim());
      if (labelLen < 1 || labelLen > 40) {
        addError(
          `hero.quickTopics.${i}.label`,
          `快捷话题第 ${i + 1} 项标题须为 1～40 个字符。`,
        );
      }
      if (!isSafeAppearanceUrl(topic.url.trim())) {
        addError(
          `hero.quickTopics.${i}.url`,
          `快捷话题第 ${i + 1} 项链接仅允许站内 / 路径或 http(s):// 地址。`,
        );
      }
    });
  }

  const headerLinks = appearance.headerLinks ?? [];
  if (headerLinks.length > 5) {
    addError("headerLinks", "顶栏外链最多配置 5 项。");
  }
  headerLinks.forEach((link, i) => {
    const labelLen = runeLength(link.label.trim());
    if (labelLen < 1 || labelLen > 40) {
      addError(
        `headerLinks.${i}.label`,
        `顶栏外链第 ${i + 1} 项名称须为 1～40 个字符。`,
      );
    }
    if (!isSafeAppearanceUrl(link.url.trim())) {
      addError(
        `headerLinks.${i}.url`,
        `顶栏外链第 ${i + 1} 项地址仅允许站内 / 路径或 http(s):// 地址。`,
      );
    }
  });

  if (appearance.footer) {
    const footer = appearance.footer;
    if (footer.copyright && runeLength(footer.copyright) > 160) {
      addError("footer.copyright", "页脚版权声明不能超过 160 个字符。");
    }
    const columns = footer.columns ?? [];
    if (columns.length > 2) {
      addError("footer.columns", "页脚链接最多配置 2 列。");
    }
    columns.forEach((col, colIdx) => {
      const titleLen = runeLength(col.title.trim());
      if (titleLen < 1 || titleLen > 40) {
        addError(
          `footer.columns.${colIdx}.title`,
          `页脚第 ${colIdx + 1} 列标题须为 1～40 个字符。`,
        );
      }
      if (col.links.length > 6) {
        addError(
          `footer.columns.${colIdx}.links`,
          `页脚第 ${colIdx + 1} 列最多配置 6 条链接。`,
        );
      }
      col.links.forEach((link, linkIdx) => {
        const labelLen = runeLength(link.label.trim());
        if (labelLen < 1 || labelLen > 40) {
          addError(
            `footer.columns.${colIdx}.links.${linkIdx}.label`,
            `页脚第 ${colIdx + 1} 列第 ${linkIdx + 1} 项链接名称须为 1～40 个字符。`,
          );
        }
        if (!isSafeAppearanceUrl(link.url.trim())) {
          addError(
            `footer.columns.${colIdx}.links.${linkIdx}.url`,
            `页脚第 ${colIdx + 1} 列第 ${linkIdx + 1} 项链接地址不合法。`,
          );
        }
      });
    });
  }

  return {
    valid: summary.length === 0,
    fieldErrors,
    summary,
  };
}

export interface AppearanceDiffItem {
  key: string;
  label: string;
  activeValue: string;
  draftValue: string;
}

const COLOR_MODE_LABELS: Record<SiteColorMode, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

const HOME_MODE_LABELS: Record<SiteHomeMode, string> = {
  portal: "门户首页",
  "first-doc": "直达首篇文档",
};

const CONTENT_WIDTH_LABELS: Record<SiteContentWidth, string> = {
  standard: "标准 (760px)",
  wide: "宽幅 (920px)",
};

export function appearanceDiffItems(
  draft: SiteAppearance,
  active: SiteAppearance | null | undefined,
  presetKey: string,
): AppearanceDiffItem[] {
  if (!active) return [];
  const d = normalizeSiteAppearance(draft, presetKey);
  const a = normalizeSiteAppearance(active, presetKey);
  const diffs: AppearanceDiffItem[] = [];
  if (d.colorMode !== a.colorMode) {
    diffs.push({
      key: "colorMode",
      label: "默认明暗模式",
      activeValue: COLOR_MODE_LABELS[a.colorMode],
      draftValue: COLOR_MODE_LABELS[d.colorMode],
    });
  }
  if (d.homeMode !== a.homeMode) {
    diffs.push({
      key: "homeMode",
      label: "首页入口模式",
      activeValue: HOME_MODE_LABELS[a.homeMode],
      draftValue: HOME_MODE_LABELS[d.homeMode],
    });
  }
  if (d.contentWidth !== a.contentWidth) {
    diffs.push({
      key: "contentWidth",
      label: "正文阅读宽度",
      activeValue: CONTENT_WIDTH_LABELS[a.contentWidth],
      draftValue: CONTENT_WIDTH_LABELS[d.contentWidth],
    });
  }
  if ((d.brandSubtitle ?? "") !== (a.brandSubtitle ?? "")) {
    diffs.push({
      key: "brandSubtitle",
      label: "品牌副标题",
      activeValue: a.brandSubtitle ?? "预设默认",
      draftValue: d.brandSubtitle ?? "预设默认",
    });
  }
  if ((d.logoAssetId ?? "") !== (a.logoAssetId ?? "")) {
    diffs.push({
      key: "logoAssetId",
      label: "浅色 Logo 素材",
      activeValue: a.logoAssetId ? "已绑定图片" : "默认标识",
      draftValue: d.logoAssetId ? "已绑定图片" : "默认标识",
    });
  }
  if ((d.darkLogoAssetId ?? "") !== (a.darkLogoAssetId ?? "")) {
    diffs.push({
      key: "darkLogoAssetId",
      label: "深色 Logo 素材",
      activeValue: a.darkLogoAssetId ? "已绑定图片" : "跟随浅色/默认",
      draftValue: d.darkLogoAssetId ? "已绑定图片" : "跟随浅色/默认",
    });
  }
  if ((d.faviconAssetId ?? "") !== (a.faviconAssetId ?? "")) {
    diffs.push({
      key: "faviconAssetId",
      label: "站点 Favicon",
      activeValue: a.faviconAssetId ? "已绑定图标" : "默认图标",
      draftValue: d.faviconAssetId ? "已绑定图标" : "默认图标",
    });
  }
  if (JSON.stringify(d.announcement) !== JSON.stringify(a.announcement)) {
    diffs.push({
      key: "announcement",
      label: "顶部公告条",
      activeValue: a.announcement?.enabled ? a.announcement.text : "未启用",
      draftValue: d.announcement?.enabled ? d.announcement.text : "未启用",
    });
  }
  if (JSON.stringify(d.hero) !== JSON.stringify(a.hero)) {
    diffs.push({
      key: "hero",
      label: "首页 Hero 文案与配置",
      activeValue: a.hero?.title ?? "模板自动派生",
      draftValue: d.hero?.title ?? "模板自动派生",
    });
  }
  if (JSON.stringify(d.headerLinks) !== JSON.stringify(a.headerLinks)) {
    diffs.push({
      key: "headerLinks",
      label: "顶栏外链",
      activeValue: `${a.headerLinks?.length ?? 0} 项`,
      draftValue: `${d.headerLinks?.length ?? 0} 项`,
    });
  }
  if (JSON.stringify(d.footer) !== JSON.stringify(a.footer)) {
    // The footer is opt-in: `null` means "no footer", not "the default footer".
    const describeFooter = (footer: SiteAppearance["footer"]): string => {
      if (!footer) return "不显示";
      const copyright = footer.copyright?.trim() ? "有版权声明" : "无版权声明";
      return `${copyright} · ${footer.columns?.length ?? 0} 组链接`;
    };
    diffs.push({
      key: "footer",
      label: "页脚",
      activeValue: describeFooter(a.footer),
      draftValue: describeFooter(d.footer),
    });
  }
  return diffs;
}

export function describeSiteThemeProblem(error: unknown): string {
  if (!(error instanceof Error)) return "操作失败，请重试。";
  const err = error as Error & {
    status?: number;
    code?: string;
    issues?: { pointer?: string; code?: string }[];
  };
  if (err.status === 403 || err.code === "FORBIDDEN") {
    return "当前账号无权修改主题与模板配置，仅项目管理员或站点负责人可保存。";
  }
  if (err.status === 409 || err.code === "ARCHIVED") {
    return "项目或站点已归档，主题与模板配置已冻结；读取仍可用。";
  }
  if (err.status === 412 || err.status === 428) {
    return "服务器上的主题草稿已变化，本地模板、外观与配色输入已保留。请确认重载核对后再保存。";
  }
  if (err.status === 422 && err.issues?.length) {
    const pointer = err.issues[0]?.pointer ?? "";
    if (pointer.startsWith("/appearance/logoAssetId")) {
      return "所选浅色 Logo 素材无效、非安全图片格式或不属于当前项目。";
    }
    if (pointer.startsWith("/appearance/darkLogoAssetId")) {
      return "所选深色 Logo 素材无效、非安全图片格式或不属于当前项目。";
    }
    if (pointer.startsWith("/appearance/faviconAssetId")) {
      return "所选 Favicon 素材无效、非安全图片格式或不属于当前项目。";
    }
    if (pointer.startsWith("/appearance/headerLinks")) {
      return "顶栏外链无效或超出 5 项限制（仅允许 / 相对路径或 http(s):// 地址）。";
    }
    if (pointer.startsWith("/appearance/announcement")) {
      return "顶部公告条文案过长或链接格式不合法。";
    }
    if (pointer.startsWith("/appearance/hero")) {
      return "首页 Hero 文案、CLI 命令或快捷话题超出长度或格式限制。";
    }
    if (pointer.startsWith("/appearance/footer")) {
      return "页脚版权或链接配置超出限制（最多 2 列，每列最多 6 项）。";
    }
    if (pointer.startsWith("/presetKey")) {
      return "模板预设标识符不合法。";
    }
    if (pointer.startsWith("/overrides")) {
      return "颜色令牌格式错误，须为 #RRGGBB 六位十六进制值。";
    }
  }
  return err.message;
}
