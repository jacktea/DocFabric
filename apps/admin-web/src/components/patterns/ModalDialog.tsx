import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@docfabric/ui/components/dialog";
import { OverlayFocusRestorer } from "./OverlayFocusRestorer.tsx";

/**
 * Shared admin overlay surface for controlled, unmount-on-close dialogs.
 *
 * Replaces the legacy `common/OverlayDialog` compatibility adapter for the
 * editor surfaces: the panel is a `@docfabric/ui` Radix Dialog, the opener is
 * restored on close, and callers keep the historical `panelClassName` /
 * `overlayClassName` contracts while using semantic console tokens.
 */
export function ModalDialog({
  label,
  onClose,
  panelClassName = "w-full max-w-md bg-card text-card-foreground rounded-xl shadow-2xl border border-border overflow-hidden",
  overlayClassName = "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4",
  children,
}: {
  label: string;
  onClose: () => void;
  panelClassName?: string;
  overlayClassName?: string;
  children: React.ReactNode;
}) {
  const contentRef = React.useRef<HTMLDivElement>(null);

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        ref={contentRef}
        unpositioned
        showCloseButton={false}
        overlayClassName={`console-palette ${overlayClassName}`}
        className={`console-palette ${panelClassName}`}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          const overlays = document.querySelectorAll(
            '[role="dialog"], [role="alertdialog"]',
          );
          const topOverlay = overlays.item(overlays.length - 1);
          if (
            topOverlay &&
            contentRef.current &&
            topOverlay !== contentRef.current
          ) {
            return;
          }
          event.stopPropagation();
          onClose();
        }}
      >
        <OverlayFocusRestorer />
        <DialogTitle className="sr-only">{label}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
