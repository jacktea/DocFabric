import { useEffect, useRef, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@docfabric/ui/components/dialog";

/**
 * @deprecated Legacy OverlayDialog compatibility adapter (P2-T055).
 * Backed by `@docfabric/ui` Radix Dialog (`unpositioned` overlay-flex layout)
 * so existing callers keep exact `panelClassName`/`overlayClassName` contracts
 * while inheriting Radix Portal, DismissableLayer stacking, and focus trap.
 * Scheduled for migration across P2-T057..P2-T065 and removal in P2-T066.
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
  // Capture trigger before React autoFocus commits inside children.
  const restoreRef = useRef<HTMLElement | null>(null);
  const capturedRef = useRef(false);
  if (typeof document !== "undefined" && !capturedRef.current) {
    restoreRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    capturedRef.current = true;
  }

  useEffect(() => {
    return () => {
      const target = restoreRef.current;
      if (target && target.isConnected !== false) {
        queueMicrotask(() => {
          if (
            target.isConnected !== false &&
            (!document.activeElement ||
              document.activeElement === document.body)
          ) {
            target.focus({ preventScroll: true });
          }
        });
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
        overlayClassName={`console-palette ${overlayClassName}`}
        className={`console-palette ${panelClassName}`}
        aria-label={label}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const target = restoreRef.current;
          if (target && target.isConnected !== false) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
