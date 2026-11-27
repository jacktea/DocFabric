import { useEffect, useState, type RefObject } from "react";

export const INLINE_INSPECTOR_MIN_WIDTH = 1120;
export const CONTAINER_FALLBACK_MEDIA_QUERY = "(max-width: 1535px)";

/** Determine whether a container width is below the inline inspector threshold. */
export function isCompactContainerWidth(
  width: number,
  minWidth = INLINE_INSPECTOR_MIN_WIDTH,
): boolean {
  if (!Number.isFinite(width) || width <= 0) return false;
  return width < minWidth;
}

/** Read the fallback viewport media query when container ref or ResizeObserver is unavailable. */
export function matchesFallbackMediaQuery(
  query = CONTAINER_FALLBACK_MEDIA_QUERY,
): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(query).matches;
}

/** Measure an element's current CSS width, returning null when unlaid out (<= 0). */
export function measureContainerWidth(
  element: HTMLElement | null,
): number | null {
  if (!element) return null;
  const rectWidth =
    typeof element.getBoundingClientRect === "function"
      ? element.getBoundingClientRect().width
      : 0;
  const width = rectWidth > 0 ? rectWidth : element.clientWidth;
  return Number.isFinite(width) && width > 0 ? width : null;
}

/**
 * Observe the host container's net width and return `true` when it is narrower
 * than `minWidth` (default `INLINE_INSPECTOR_MIN_WIDTH = 1120` px), falling back
 * to `(max-width: 1535px)` when no container ref or `ResizeObserver` is present.
 */
export function useContainerBreakpoint(
  containerRef?: RefObject<HTMLElement | null>,
  minWidth = INLINE_INSPECTOR_MIN_WIDTH,
): boolean {
  const containerEl = containerRef?.current ?? null;
  const [compact, setCompact] = useState<boolean>(() => {
    const measured = measureContainerWidth(containerEl);
    if (measured !== null) {
      return isCompactContainerWidth(measured, minWidth);
    }
    return matchesFallbackMediaQuery();
  });

  useEffect(() => {
    const target = containerRef?.current ?? null;
    if (target && typeof ResizeObserver !== "undefined") {
      const syncFromElement = () => {
        const measured = measureContainerWidth(target);
        if (measured !== null) {
          setCompact(isCompactContainerWidth(measured, minWidth));
        } else {
          setCompact(matchesFallbackMediaQuery());
        }
      };

      syncFromElement();
      const observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect?.width;
        if (typeof entryWidth === "number" && entryWidth > 0) {
          setCompact(isCompactContainerWidth(entryWidth, minWidth));
          return;
        }
        syncFromElement();
      });
      observer.observe(target);
      return () => observer.disconnect();
    }

    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia(CONTAINER_FALLBACK_MEDIA_QUERY);
    const onChange = () => setCompact(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [containerRef, containerEl, minWidth]);

  return compact;
}
