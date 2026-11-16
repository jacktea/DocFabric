import type { ReactNode } from "react";
import { useDialogAccessibility } from "./dialogA11y.ts";

/**
 * 手写浮层的共享模态包装（P2-T013，原型 D2）：
 * 遮罩 + role="dialog" 面板，内建焦点移入/Tab 循环/Esc 关闭/遮罩点击关闭/
 * 关闭后焦点恢复。头部与表单结构由调用方保持原样，不做视觉重设计。
 */
export function OverlayDialog({
  label,
  onClose,
  panelClassName = "w-full max-w-md bg-[var(--console-surface)] text-[var(--console-ink)] rounded-xl shadow-2xl border border-[var(--console-line)] overflow-hidden",
  overlayClassName = "fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4",
  children,
}: {
  label: string;
  onClose: () => void;
  panelClassName?: string;
  overlayClassName?: string;
  children: ReactNode;
}) {
  const overlayRef = useDialogAccessibility({ onClose });
  return (
    <div
      className={overlayClassName}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={panelClassName}
      >
        {children}
      </div>
    </div>
  );
}
