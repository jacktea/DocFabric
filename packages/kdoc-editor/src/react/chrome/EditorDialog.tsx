import { useEffect, useRef, type ReactNode } from "react";
import { getActiveElementInRoot } from "../../core/domRoot.ts";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  type DialogSize,
} from "./EditorPrimitives.tsx";

/**
 * Shared editor dialog surface.
 *
 * Every editor dialog (link, document reference, submit, archive, history,
 * locale/collection/version pickers, comparison) is hosted by the self-contained
 * EditorPrimitives Dialog so Portal stacking, focus trapping, Esc dismissal
 * and the panel proportions stay consistent in both admin-web and Shadow DOM.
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
    const active = getActiveElementInRoot(document);
    restoreRef.current = active instanceof HTMLElement ? active : null;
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
            <DialogBody className="kdoc-ui-dialog-body-scroll">
              {children}
            </DialogBody>
            {footer && <DialogFooter>{footer}</DialogFooter>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
