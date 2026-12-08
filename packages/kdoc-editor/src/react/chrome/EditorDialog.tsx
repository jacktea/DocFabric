import type { ReactNode } from "react";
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
 * EditorPrimitives Dialog so Portal stacking, focus trapping, Esc dismissal,
 * focus restoration and panel proportions stay consistent in both Light DOM
 * and Shadow DOM.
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
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose();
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
