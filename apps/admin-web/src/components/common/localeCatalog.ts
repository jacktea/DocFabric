/**
 * 控制台统一的 BCP-47 语言预设目录：文档/FAQ「添加语言变体」弹窗与站点
 * 「默认语言 / 启用语言」共用同一份来源，避免各入口各自维护一套语言列表。
 * 2026-11-25 用户直报：语种词表属于全局/组织级维护，站点与编校入口不再提供
 * 「自定义语言」自由新增；预设之外的存量值仍按原样展示与管理，组织级词表维护
 * 待单独规划。
 */
export const LOCALE_PRESETS = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" },
  { value: "ko-KR", label: "한국어 (ko-KR)" },
  { value: "fr-FR", label: "Français (fr-FR)" },
  { value: "de-DE", label: "Deutsch (de-DE)" },
  { value: "es-ES", label: "Español (es-ES)" },
] as const;

export interface LocaleOption {
  value: string;
  label: string;
  isPreset: boolean;
}

export function buildLocaleOptions(
  extraLocales: readonly (string | null | undefined)[] = [],
): LocaleOption[] {
  const out: LocaleOption[] = LOCALE_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.label,
    isPreset: true,
  }));
  const seenLower = new Set(out.map((item) => item.value.toLowerCase()));
  for (const raw of extraLocales) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);
    out.push({
      value: trimmed,
      label: `${trimmed}（自定义）`,
      isPreset: false,
    });
  }
  return out;
}
