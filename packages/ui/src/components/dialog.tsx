import * as React from "react";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "../lib/utils.ts";
import { Button } from "./button.tsx";

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

const DIALOG_SIZE_CLASS = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-md",
  lg: "sm:max-w-lg",
  xl: "sm:max-w-xl",
  "2xl": "sm:max-w-2xl",
  "3xl": "sm:max-w-3xl",
  "4xl": "sm:max-w-5xl",
  full: "max-w-none sm:max-w-none",
} as const;

export type DialogSize = keyof typeof DIALOG_SIZE_CLASS;
export type DialogLayout = "default" | "panel";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/**
 * Help affordances in the header are secondary: when they happen to be the
 * first tabbable element, opening the dialog should still land on the primary
 * control instead of the "?" trigger (which would also pop its tooltip).
 */
function firstNonHelpTabbable(container: HTMLElement): HTMLElement | null {
  const tabbables = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length,
  );
  if (tabbables.length === 0) return null;
  if (!tabbables[0].matches("[data-dialog-help-tip]")) return null;
  return (
    tabbables.find((element) => !element.matches("[data-dialog-help-tip]")) ??
    null
  );
}

function DialogContent({
  className,
  overlayClassName,
  children,
  showCloseButton = true,
  unpositioned = false,
  size,
  layout = "default",
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  overlayClassName?: string;
  unpositioned?: boolean;
  size?: DialogSize;
  layout?: DialogLayout;
}) {
  const isPanel = layout === "panel";
  const resolvedSize: DialogSize =
    size ?? (unpositioned && !isPanel ? "md" : "lg");
  const sizeClass = DIALOG_SIZE_CLASS[resolvedSize];

  const handleOpenAutoFocus = (event: Event) => {
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented) return;
    if (!(event.target instanceof HTMLElement)) return;
    const next = firstNonHelpTabbable(event.target);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  const closeButton = showCloseButton && (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      className={cn(
        "absolute inline-flex items-center justify-center text-muted-foreground opacity-80 ring-offset-surface transition-colors hover:bg-secondary hover:text-foreground hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        isPanel
          ? "top-3 right-4 size-8 rounded-lg"
          : "top-4 right-4 rounded-md p-1",
      )}
    >
      <XIcon />
      <span className="sr-only">关闭</span>
    </DialogPrimitive.Close>
  );

  if (unpositioned) {
    return (
      <DialogPortal data-slot="dialog-portal">
        <DialogOverlay
          className={cn(
            "flex items-center justify-center p-4",
            overlayClassName,
          )}
        >
          <DialogPrimitive.Content
            data-slot="dialog-content"
            data-layout={layout}
            data-size={resolvedSize}
            className={cn(
              "group/dialog-content relative z-50 w-full rounded-xl border border-border bg-card text-card-foreground shadow-2xl outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
              sizeClass,
              isPanel &&
                "flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 shadow-xl",
              className,
            )}
            onOpenAutoFocus={handleOpenAutoFocus}
            {...props}
          >
            {children}
            {closeButton}
          </DialogPrimitive.Content>
        </DialogOverlay>
      </DialogPortal>
    );
  }

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-layout={layout}
        data-size={resolvedSize}
        className={cn(
          "group/dialog-content fixed top-[50%] left-[50%] z-50 w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] rounded-xl border border-border bg-card text-card-foreground shadow-xl duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
          isPanel
            ? "flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0"
            : "grid gap-4 p-6",
          sizeClass,
          className,
        )}
        onOpenAutoFocus={handleOpenAutoFocus}
        {...props}
      >
        {children}
        {closeButton}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-1.5 text-center sm:text-left",
        "group-data-[layout=panel]/dialog-content:shrink-0 group-data-[layout=panel]/dialog-content:border-b group-data-[layout=panel]/dialog-content:border-border group-data-[layout=panel]/dialog-content:px-6 group-data-[layout=panel]/dialog-content:py-4 group-data-[layout=panel]/dialog-content:pr-12 group-data-[layout=panel]/dialog-content:text-left",
        className,
      )}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  closeLabel = "关闭",
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
  closeLabel?: string;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        "group-data-[layout=panel]/dialog-content:shrink-0 group-data-[layout=panel]/dialog-content:border-t group-data-[layout=panel]/dialog-content:border-border group-data-[layout=panel]/dialog-content:bg-muted/20 group-data-[layout=panel]/dialog-content:px-6 group-data-[layout=panel]/dialog-content:py-3.5 group-data-[layout=panel]/dialog-content:sm:flex-row group-data-[layout=panel]/dialog-content:sm:items-center group-data-[layout=panel]/dialog-content:sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">{closeLabel}</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base leading-snug font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-[13px] leading-relaxed text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
