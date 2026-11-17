import { useEffect, useRef, type ReactNode } from "react";
import {
  Button,
  ConsoleIcon,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";

export function NavigationDrawer({
  label,
  open = true,
  onClose,
  children,
}: {
  label: string;
  open?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) onClose();
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [open, onClose]);

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <SheetContent
        side="left"
        showCloseButton={false}
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          openerRef.current =
            active instanceof HTMLElement && active !== document.body
              ? active
              : null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          openerRef.current = null;
          const active = document.activeElement;
          const sheetEl =
            event.currentTarget instanceof HTMLElement
              ? event.currentTarget
              : null;
          const focusAlreadyMoved =
            active instanceof HTMLElement &&
            active !== document.body &&
            (!sheetEl || !sheetEl.contains(active));
          if (focusAlreadyMoved) {
            event.preventDefault();
            return;
          }
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
        className="w-64 max-w-[85vw] gap-0 border-r border-border bg-muted p-0 text-foreground lg:hidden"
      >
        <SheetHeader className="flex-row items-center justify-between space-y-0 border-b border-border px-3 py-2">
          <SheetTitle className="text-sm font-medium text-foreground">
            {label}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {label}抽屉菜单
          </SheetDescription>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="关闭导航"
            onClick={onClose}
          >
            <ConsoleIcon name="close" size={16} />
          </Button>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto [&>aside]:w-full">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
