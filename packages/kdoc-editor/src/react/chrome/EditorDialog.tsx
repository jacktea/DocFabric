import { useEffect, useRef, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@docfabric/ui/components/dialog";
import { Button } from "@docfabric/ui/components/button";
import { EditorIcon } from "./EditorIcon.tsx";

/**
 * Shared editor dialog surface.
 *
 * Every editor dialog (link, document reference, cross-site target, submit,
 * archive, history, locale/collection/version pickers, comparison) is hosted
 * by the console `@docfabric/ui` Dialog so Portal stacking, scroll lock,
 * focus trapping, Esc dismissal and the shared card styling match the rest of
 * the admin console. The previous focused control is captured before Radix
 * autofocus commits and restored on close, which keeps the ProseMirror
 * selection and its toolbar focus path intact.
 */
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
  const restoreRef = useRef<HTMLElement | null>(null);
  const capturedRef = useRef(false);
  if (typeof document !== "undefined" && !capturedRef.current) {
    restoreRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    capturedRef.current = true;
  }
  // Controlled callers unmount the dialog on close; Radix's onCloseAutoFocus
  // does not run in that path, so restore the opener (ProseMirror's focused
  // surface or the toolbar trigger) explicitly.
  useEffect(() => {
    return () => {
      const target = restoreRef.current;
      if (target && target.isConnected !== false) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        unpositioned
        showCloseButton={false}
        overlayClassName="console-palette"
        className={`console-palette editor-dialog p-0 overflow-hidden flex flex-col ${wide ? "editor-comparison-dialog" : "w-[min(560px,90vw)] max-h-[85vh]"}`}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose();
        }}
        onCloseAutoFocus={(event) => {
          const target = restoreRef.current;
          if (target && target.isConnected !== false) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className="p-5 border-b flex justify-between items-center shrink-0">
          <h2 className="font-semibold">{title}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭对话框"
            onClick={onClose}
          >
            <EditorIcon name="x" size={14} />
          </Button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto overflow-x-hidden min-h-0 flex-1">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
