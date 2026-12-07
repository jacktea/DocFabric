import type { KdocEditorVariant } from "@docfabric/kdoc-editor";

export const EDITOR_VARIANT_STORAGE_KEY = "docfabric.admin.editorVariant.v1";
export const DEFAULT_EDITOR_VARIANT: KdocEditorVariant = "block";

export interface EditorVariantOption {
  variant: KdocEditorVariant;
  label: string;
  shortLabel: string;
  description: string;
  icon: "view_list" | "edit_document";
}

export const EDITOR_VARIANT_OPTIONS: readonly EditorVariantOption[] = [
  {
    variant: "block",
    label: "块式编辑",
    shortLabel: "块式",
    description: "左侧块轨、斜杠命令与选区气泡",
    icon: "view_list",
  },
  {
    variant: "classic",
    label: "传统富文本",
    shortLabel: "传统",
    description: "顶部固定格式化工具栏与组件菜单",
    icon: "edit_document",
  },
];

/** Resolve display metadata for a given editor variant, falling back to "block". */
export function getEditorVariantOption(
  variant: KdocEditorVariant,
): EditorVariantOption {
  return (
    EDITOR_VARIANT_OPTIONS.find((opt) => opt.variant === variant) ??
    EDITOR_VARIANT_OPTIONS[0]
  );
}

/** Parse persisted editor variant preference safely; defaults to "block". */
export function parseEditorVariantPreference(
  raw: string | null | undefined,
): KdocEditorVariant {
  return raw === "classic" ? "classic" : DEFAULT_EDITOR_VARIANT;
}

/** Read persisted editor variant preference from localStorage; degrades safely when unavailable. */
export function loadEditorVariantPreference(): KdocEditorVariant {
  if (typeof window === "undefined") return DEFAULT_EDITOR_VARIANT;
  try {
    return parseEditorVariantPreference(
      window.localStorage.getItem(EDITOR_VARIANT_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_EDITOR_VARIANT;
  }
}

/** Persist editor variant preference to localStorage; ignores privacy/quota storage errors. */
export function saveEditorVariantPreference(variant: KdocEditorVariant): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      EDITOR_VARIANT_STORAGE_KEY,
      parseEditorVariantPreference(variant),
    );
  } catch {
    // 隐私模式或受限存储时安全降级为内存态
  }
}
