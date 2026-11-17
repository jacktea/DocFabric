import { useRef } from "react";

/** Restores focus for controlled dialogs opened by page actions outside the dialog root. */
export function useDialogFocus(initialFocus?: { current: HTMLElement | null }) {
  const opener = useRef<HTMLElement | null>(null);

  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement ? active : null;
      if (initialFocus?.current) {
        event.preventDefault();
        initialFocus.current.focus();
      }
    },
    onCloseAutoFocus(event: Event) {
      const target = opener.current;
      opener.current = null;
      if (target?.isConnected && target !== document.body) {
        event.preventDefault();
        target.focus({ preventScroll: true });
      }
    },
  };
}
