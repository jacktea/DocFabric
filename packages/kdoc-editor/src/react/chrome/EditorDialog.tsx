import { useEffect, useRef, type ReactNode } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  type DialogSize,
} from "@docfabric/ui/components/dialog";

/**
 * Shared editor dialog surface.
 *
 * Every editor dialog (link, document reference, cross-site target, submit,
 * archive, history, locale/collection/version pickers, comparison) is hosted
 * by the console `@docfabric/ui` Dialog so Portal stacking, scroll lock,
 * focus trapping, Esc dismissal and the shared panel proportions match the rest
 * of the admin console. The previous focused control is captured before Radix
 * autofocus commits and restored on close, which keeps the ProseMirror
 * selection and its toolbar focus path intact.
 */
export function EditorDialog({
  title,
  description,
  size = "lg",
  footer,
  flushBody = false,
  children,
  onClose,
}: {
  title: string;
  description?: string;
  size?: DialogSize;
  footer?: ReactNode;
  flushBody?: boolean;
  children: ReactNode;
  onClose: () => void;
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
        layout="panel"
        size={size}
        overlayClassName="console-palette"
        className="console-palette shadow-2xl"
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
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {flushBody ? (
          children
        ) : (
          <>
            <DialogBody className="overflow-x-hidden">{children}</DialogBody>
            {footer && <DialogFooter>{footer}</DialogFooter>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
