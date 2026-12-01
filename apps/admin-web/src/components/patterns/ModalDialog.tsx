import * as React from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  type DialogLayout,
  type DialogSize,
} from "@docfabric/ui/components/dialog";
import { OverlayFocusRestorer } from "./OverlayFocusRestorer.tsx";

/**
 * Shared admin overlay surface for controlled, unmount-on-close dialogs.
 *
 * Replaces the legacy `common/OverlayDialog` compatibility adapter for the
 * editor surfaces: the panel is a `@docfabric/ui` Radix Dialog, the opener is
 * restored on close, and callers can opt into `layout="panel"` and `size`
 * while keeping `panelClassName` / `overlayClassName` backwards compatibility.
 */
export function ModalDialog({
  label,
  title,
  description,
  titleAction,
  footer,
  flushBody = false,
  onClose,
  size = "md",
  layout = "default",
  showCloseButton,
  panelClassName,
  overlayClassName = "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4",
  fallbackFocusRef,
  fallbackFocusElement,
  initialFocusRef,
  children,
}: {
  label: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  /**
   * Optional inline control rendered right after the title. It stays outside
   * the heading element so the dialog's accessible name remains the title.
   */
  titleAction?: React.ReactNode;
  footer?: React.ReactNode;
  flushBody?: boolean;
  onClose: () => void;
  size?: DialogSize;
  layout?: DialogLayout;
  showCloseButton?: boolean;
  panelClassName?: string;
  overlayClassName?: string;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  fallbackFocusElement?: HTMLElement | null;
  /**
   * Open-animation focus target. Without it the first tabbable element wins,
   * which may be a secondary header affordance instead of the primary control.
   */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const contentRef = React.useRef<HTMLDivElement>(null);
  const isPanel = layout === "panel";
  const resolvedShowClose = showCloseButton ?? isPanel;
  const resolvedPanelClassName =
    panelClassName ??
    (isPanel
      ? "console-palette shadow-2xl"
      : "w-full max-w-md bg-card text-card-foreground rounded-xl shadow-2xl border border-border overflow-hidden");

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
        layout={layout}
        size={size}
        showCloseButton={resolvedShowClose}
        overlayClassName={`console-palette ${overlayClassName}`}
        className={`console-palette ${resolvedPanelClassName}`}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          if (initialFocusRef?.current) {
            event.preventDefault();
            initialFocusRef.current.focus();
          }
        }}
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
        <OverlayFocusRestorer
          fallbackFocusRef={fallbackFocusRef}
          fallbackElement={fallbackFocusElement}
        />
        {isPanel ? (
          <>
            <DialogHeader>
              {titleAction ? (
                <div className="flex items-center gap-1.5">
                  <DialogTitle>{title ?? label}</DialogTitle>
                  {titleAction}
                </div>
              ) : (
                <DialogTitle>{title ?? label}</DialogTitle>
              )}
              {description && (
                <DialogDescription>{description}</DialogDescription>
              )}
            </DialogHeader>
            {flushBody ? (
              children
            ) : (
              <>
                <DialogBody className="overflow-x-hidden">
                  {children}
                </DialogBody>
                {footer && <DialogFooter>{footer}</DialogFooter>}
              </>
            )}
          </>
        ) : (
          <>
            <DialogTitle className="sr-only">{label}</DialogTitle>
            {children}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
