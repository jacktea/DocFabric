// Template preset copy (hero + subtitle + label) for the five Site templates.
//
// This is chrome, not author content: an English Site must not fall back to the
// Chinese preset copy. It lives outside `readerI18n.ts` because only the server
// (site.ts) resolves presets, while the reader page ships the UI dictionary to
// the browser; keeping the preset tables here keeps that bundle small.
import { resolveUiLocale } from "./readerI18n.ts";

/**
 * Template defaults are chrome, not author content: an English Site must not
 * fall back to the Chinese preset copy. The Site's default Locale picks them.
 */
export interface TemplateDefaults {
  label: string;
  defaultSubtitle: string;
  heroTitle: (siteName: string) => string;
  heroSubtitle: (siteName: string) => string;
}

const templateDefaultsZh: Record<string, TemplateDefaults> = {
  "help-center": {
    label: "帮助中心",
    defaultSubtitle: "帮助中心",
    heroTitle: () => "需要了解什么内容？",
    heroSubtitle: (siteName: string) =>
      `浏览 ${siteName} 的产品文档、常见问题与参考资料。`,
  },
  "developer-portal": {
    label: "开发者门户",
    defaultSubtitle: "开发者文档",
    heroTitle: (siteName: string) => `构建与集成 ${siteName}`,
    heroSubtitle: (siteName: string) =>
      `浏览 ${siteName} 的工程指南、工具链说明与固定 API 契约参考。`,
  },
  "internal-knowledge": {
    label: "内部知识库",
    defaultSubtitle: "内部知识库",
    heroTitle: (siteName: string) => `${siteName} 知识工作台`,
    heroSubtitle: () => "按空间目录、批准修订与受众范围快速定位团队文档。",
  },
  "partner-portal": {
    label: "合作伙伴门户",
    defaultSubtitle: "合作伙伴门户",
    heroTitle: (siteName: string) => `${siteName} 解决方案与交付门户`,
    heroSubtitle: () =>
      "获取面向系统集成与联合交付的产品手册、接口规范与常见问题。",
  },
  blank: {
    label: "极简空白",
    defaultSubtitle: "文档",
    heroTitle: (siteName: string) => siteName,
    heroSubtitle: () => "产品文档与参考目录索引。",
  },
};

const templateDefaultsEn: Record<string, TemplateDefaults> = {
  "help-center": {
    label: "Help center",
    defaultSubtitle: "Help center",
    heroTitle: () => "What are you looking for?",
    heroSubtitle: (siteName: string) =>
      `Browse the product documentation, frequently asked questions and reference material for ${siteName}.`,
  },
  "developer-portal": {
    label: "Developer portal",
    defaultSubtitle: "Developer docs",
    heroTitle: (siteName: string) => `Build and integrate with ${siteName}`,
    heroSubtitle: (siteName: string) =>
      `Read the engineering guides, toolchain notes and pinned API contract reference for ${siteName}.`,
  },
  "internal-knowledge": {
    label: "Internal knowledge base",
    defaultSubtitle: "Internal knowledge base",
    heroTitle: (siteName: string) => `${siteName} knowledge workspace`,
    heroSubtitle: () =>
      "Find team documents by space tree, approved revision and audience.",
  },
  "partner-portal": {
    label: "Partner portal",
    defaultSubtitle: "Partner portal",
    heroTitle: (siteName: string) =>
      `${siteName} solutions and delivery portal`,
    heroSubtitle: () =>
      "Product manuals, interface specifications and answers for system integration and joint delivery.",
  },
  blank: {
    label: "Blank",
    defaultSubtitle: "Documentation",
    heroTitle: (siteName: string) => siteName,
    heroSubtitle: () => "Product documentation and reference index.",
  },
};

/** Preset copy for one template in the Site's shell Locale. */
export function templateDefaults(
  templateKey: string,
  locale: string | null | undefined,
): TemplateDefaults {
  const table =
    resolveUiLocale(locale) === "zh-CN"
      ? templateDefaultsZh
      : templateDefaultsEn;
  return table[templateKey] ?? table["help-center"];
}
