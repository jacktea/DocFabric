import { useEffect, useRef, type ReactNode } from "react";

export function EditorDialog({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => {
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={`editor-dialog rounded-xl p-0 shadow-2xl border border-slate-200 ${wide ? "editor-comparison-dialog" : "w-[min(560px,90vw)]"}`}
    >
      <div className="p-5 border-b flex justify-between items-center">
        <h2 className="font-semibold">{title}</h2>
        <button aria-label="关闭对话框" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="p-5 space-y-4">{children}</div>
    </dialog>
  );
}
