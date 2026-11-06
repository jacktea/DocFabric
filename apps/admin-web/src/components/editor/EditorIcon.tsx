// 编辑器统一图标入口。所有编辑器图标都来自 src/assets/editor-icons/*.svg，
// 组件只负责尺寸与 currentColor 着色；不要在业务组件里内联 <svg> 路径。
// 需要整体换图标集时，用同名的 iconfont/图标库 SVG 覆盖 assets 目录即可，
// 文件名即这里导入的组件名（见该目录 README）。
import type { CSSProperties } from "react";

import bold from "../../assets/editor-icons/bold.svg?raw";
import italic from "../../assets/editor-icons/italic.svg?raw";
import underline from "../../assets/editor-icons/underline.svg?raw";
import strikethrough from "../../assets/editor-icons/strikethrough.svg?raw";
import code from "../../assets/editor-icons/code.svg?raw";
import highlight from "../../assets/editor-icons/highlight.svg?raw";
import textColor from "../../assets/editor-icons/text-color.svg?raw";
import link from "../../assets/editor-icons/link.svg?raw";
import unlink from "../../assets/editor-icons/unlink.svg?raw";
import copy from "../../assets/editor-icons/copy.svg?raw";
import download from "../../assets/editor-icons/download.svg?raw";
import trash from "../../assets/editor-icons/trash.svg?raw";
import crop from "../../assets/editor-icons/crop.svg?raw";
import edit from "../../assets/editor-icons/edit.svg?raw";
import replace from "../../assets/editor-icons/replace.svg?raw";
import alignLeft from "../../assets/editor-icons/align-left.svg?raw";
import alignCenter from "../../assets/editor-icons/align-center.svg?raw";
import alignRight from "../../assets/editor-icons/align-right.svg?raw";
import alignJustify from "../../assets/editor-icons/align-justify.svg?raw";
import textType from "../../assets/editor-icons/text-type.svg?raw";
import moreHorizontal from "../../assets/editor-icons/more-horizontal.svg?raw";
import chevronDown from "../../assets/editor-icons/chevron-down.svg?raw";
import chevronRight from "../../assets/editor-icons/chevron-right.svg?raw";
import plus from "../../assets/editor-icons/plus.svg?raw";
import gripVertical from "../../assets/editor-icons/grip-vertical.svg?raw";
import x from "../../assets/editor-icons/x.svg?raw";
import table from "../../assets/editor-icons/table.svg?raw";
import mergeCells from "../../assets/editor-icons/merge-cells.svg?raw";
import splitCells from "../../assets/editor-icons/split-cells.svg?raw";
import scissors from "../../assets/editor-icons/scissors.svg?raw";
import fill from "../../assets/editor-icons/fill.svg?raw";
import border from "../../assets/editor-icons/border.svg?raw";
import noColor from "../../assets/editor-icons/no-color.svg?raw";
import settings from "../../assets/editor-icons/settings.svg?raw";
import columnsEven from "../../assets/editor-icons/columns-even.svg?raw";
import tableHeaderRow from "../../assets/editor-icons/table-header-row.svg?raw";
import tableHeaderColumn from "../../assets/editor-icons/table-header-column.svg?raw";
import fileText from "../../assets/editor-icons/file-text.svg?raw";
import image from "../../assets/editor-icons/image.svg?raw";
import paperclip from "../../assets/editor-icons/paperclip.svg?raw";
import snippet from "../../assets/editor-icons/snippet.svg?raw";
import externalLink from "../../assets/editor-icons/external-link.svg?raw";

const ICONS = {
  bold,
  italic,
  underline,
  strikethrough,
  code,
  highlight,
  "text-color": textColor,
  link,
  unlink,
  copy,
  download,
  trash,
  crop,
  edit,
  replace,
  "align-left": alignLeft,
  "align-center": alignCenter,
  "align-right": alignRight,
  "align-justify": alignJustify,
  "text-type": textType,
  "more-horizontal": moreHorizontal,
  "chevron-down": chevronDown,
  "chevron-right": chevronRight,
  plus,
  "grip-vertical": gripVertical,
  x,
  table,
  "merge-cells": mergeCells,
  "split-cells": splitCells,
  scissors,
  fill,
  border,
  "no-color": noColor,
  settings,
  "columns-even": columnsEven,
  "table-header-row": tableHeaderRow,
  "table-header-column": tableHeaderColumn,
  "file-text": fileText,
  image,
  paperclip,
  snippet,
  "external-link": externalLink,
} as const;

export type EditorIconName = keyof typeof ICONS;

/**
 * 渲染一枚统一图标。SVG 源文件不含 width/height，尺寸完全由这里控制；
 * `accent` 用于颜色类图标（文字色/底色/边框）显示当前选中色，对应 SVG 里的
 * `var(--editor-icon-accent, currentColor)`。
 */
export function EditorIcon({
  name,
  size = 16,
  className,
  accent,
}: {
  name: EditorIconName;
  size?: number;
  className?: string;
  accent?: string;
}) {
  const style = {
    width: size,
    height: size,
    ...(accent ? { "--editor-icon-accent": accent } : {}),
  } as CSSProperties;
  return (
    <span
      className={`editor-icon${className ? ` ${className}` : ""}`}
      style={style}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}
