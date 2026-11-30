import * as React from "react";

/**
 * Rendered as the first child of a Radix overlay (Dialog/Sheet/DialogContent)
 * that closes by controlled unmount. Radix's `onCloseAutoFocus` never runs in
 * that case, so this component captures the opener at mount (before any
 * autofocus moves focus into the overlay) and restores it on unmount — the
 * same contract the legacy `common/dialogA11y` stack provided.
 *
 * Renders nothing; it exists purely for its mount/unmount effects.
 */
export function OverlayFocusRestorer({
  fallbackFocusRef,
  fallbackElement,
}: {
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  fallbackElement?: HTMLElement | null;
} = {}) {
  const openerRef = React.useRef<HTMLElement | null>(
    typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  React.useEffect(
    () => () => {
      const opener = openerRef.current;
      const openerInClosedMenu = Boolean(
        opener?.closest(
          '[role="menu"][data-state="closed"], [role="menu"][hidden]',
        ),
      );
      const openerFocusable =
        Boolean(opener?.isConnected) &&
        opener !== document.body &&
        !openerInClosedMenu &&
        (opener ? opener.getClientRects().length > 0 : false);
      if (openerFocusable && opener) {
        opener.focus({ preventScroll: true });
        return;
      }
      const fallback = fallbackElement ?? fallbackFocusRef?.current ?? null;
      if (fallback?.isConnected && fallback !== document.body) {
        fallback.focus({ preventScroll: true });
      }
    },
    [fallbackElement, fallbackFocusRef],
  );
  return null;
}
