/**
 * 控制台统一的 BCP-47 语言预设目录（2026-11-23）：文档「添加语言变体」与
 * FAQ「添加语言变体」共用同一份来源，避免两个弹窗各自维护一套语言列表。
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

/** 预设之外的“自定义语言标识”选项值（不是合法 Locale 本身）。 */
export const CUSTOM_LOCALE_OPTION = "__custom__";
