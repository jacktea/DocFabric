import type { ReactNode } from "react";
import {
  ClassicToolbar,
  type ClassicToolbarProps,
} from "./chrome/ClassicToolbar.tsx";
import type { KdocEditorMode } from "./KdocEditor.tsx";

export interface ClassicEditorShellProps extends Omit<
  ClassicToolbarProps,
  "readOnly"
> {
  mode?: KdocEditorMode;
  editable?: boolean;
  /** 作为独立外壳包裹画布时传入正文内容；在 KdocEditor 中由稳定宿主渲染正文以保障无损切换。 */
  children?: ReactNode;
}

/**
 * 传统富文本模式外壳（P2-T134）：
 * - 自带顶部固定格式化工具栏（ClassicToolbar）与上下文快捷条；
 * - mode="preview" 隐藏工具栏呈现纯净只读视图，editable=false 禁用工具栏编辑项；
 * - 不要求宿主预留 48px/64px 左侧块轨留白。
 */
export function ClassicEditorShell({
  mode = "edit",
  editable = true,
  children,
  ...toolbarProps
}: ClassicEditorShellProps) {
  const preview = mode === "preview";
  const readOnly = preview || !editable;

  return (
    <div
      className="kdoc-classic-shell-chrome"
      data-testid="classic-editor-shell"
    >
      {!preview && <ClassicToolbar {...toolbarProps} readOnly={readOnly} />}
      {children ? <div className="kdoc-classic-canvas">{children}</div> : null}
    </div>
  );
}
