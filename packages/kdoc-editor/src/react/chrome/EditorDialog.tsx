import { useLayoutEffect, useRef, type ReactNode } from "react";
import { EditorIcon } from "./EditorIcon.tsx";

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
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous && previous.isConnected !== false) {
        previous.focus({ preventScroll: true });
      }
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
      className={`editor-dialog rounded-xl p-0 shadow-2xl border border-slate-200 overflow-hidden flex flex-col ${wide ? "editor-comparison-dialog" : "w-[min(560px,90vw)] max-h-[85vh]"}`}
    >
      <div className="p-5 border-b flex justify-between items-center shrink-0">
        <h2 className="font-semibold">{title}</h2>
        <button aria-label="关闭对话框" onClick={onClose}>
          <EditorIcon name="x" size={14} />
        </button>
      </div>
      <div className="p-5 space-y-4 overflow-y-auto overflow-x-hidden min-h-0 flex-1">
        {children}
      </div>
    </dialog>
  );
}
