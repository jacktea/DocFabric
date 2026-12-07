import type { ComponentProps } from "react";
import { Button } from "./EditorPrimitives.tsx";
import { EditorIcon, type EditorIconName } from "./EditorIcon.tsx";

export interface IconButtonProps extends Omit<
  ComponentProps<"button">,
  "children" | "title"
> {
  icon: EditorIconName;
  /** 无障碍名称，同时作为默认 tooltip。 */
  label: string;
  /** 覆盖 tooltip（例如随选区变化的删除行/列/表提示）。 */
  title?: string;
  /** 开关型按钮的按下态；不传则不输出 aria-pressed。 */
  pressed?: boolean;
  /** 图标后的展开箭头（下拉触发器）。 */
  withChevron?: boolean;
  tone?: "default" | "danger";
  iconSize?: number;
  /** 颜色类图标（文字色/底色/边框）的当前色。 */
  accent?: string;
}

/**
 * 工具栏统一的图标按钮：28px 方形热区、hover/pressed/disabled/危险色状态
 * 一致。所有图标按钮都应使用它，避免各工具栏出现不同尺寸和状态样式。
 *
 * The control uses the self-contained `@docfabric/kdoc-editor` Button
 * primitive so toolbar chrome preserves focus ring, disabled and pressed
 * semantics without requiring an external UI kit or Tailwind host config.
 */
export function IconButton({
  icon,
  label,
  title,
  pressed,
  withChevron = false,
  tone = "default",
  iconSize = 16,
  accent,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <Button
      {...rest}
      type={type}
      variant="ghost"
      size="icon-sm"
      title={title ?? label}
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={rest.disabled ? "true" : rest["aria-disabled"]}
      data-editor-icon-button=""
      className={`editor-icon-button${withChevron ? " has-chevron" : ""}${
        tone === "danger" ? " is-danger" : ""
      }${className ? ` ${className}` : ""}`}
    >
      <EditorIcon name={icon} size={iconSize} accent={accent} />
      {withChevron && (
        <EditorIcon
          name="chevron-down"
          size={8}
          className="editor-icon-chevron"
        />
      )}
    </Button>
  );
}
