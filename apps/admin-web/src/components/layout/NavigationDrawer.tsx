import { useEffect, type ReactNode } from "react";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { Icon } from "../common/Icon.tsx";

export function NavigationDrawer({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const overlayRef = useDialogAccessibility({ onClose });

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) onClose();
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [onClose]);

  return (
    <div
      className="console-drawer fixed inset-0 z-50 bg-slate-900/40 lg:hidden"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="console-sidebar absolute inset-y-0 left-0 flex w-64 max-w-[85vw] flex-col shadow-xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--console-line)] px-3 py-2">
          <span className="text-sm font-medium text-[var(--console-ink)]">
            {label}
          </span>
          <button
            type="button"
            aria-label="关闭导航"
            onClick={onClose}
            className="console-button h-9 w-9 p-0"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 [&>aside]:w-full">{children}</div>
      </div>
    </div>
  );
}
