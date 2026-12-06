import { activateKdocTab } from "./tabsBehavior.ts";

const ANCHOR_HIGHLIGHT = "kdoc-anchor-highlight";
const highlightTimers = new WeakMap<
  HTMLElement,
  ReturnType<typeof setTimeout>
>();

/** Reveal a rendered KDoc block and move keyboard focus to its location. */
export function revealKdocAnchor(target: HTMLElement) {
  for (
    let parent = target.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (parent.tagName === "DETAILS") {
      (parent as HTMLDetailsElement).open = true;
    } else if (
      parent.classList.contains("kdoc-tab") &&
      parent.parentElement?.classList.contains("kdoc-tabs-panels") &&
      parent.parentElement.parentElement?.classList.contains("kdoc-tabs")
    ) {
      const panels = parent.parentElement;
      const tabs = panels.parentElement;
      const sections = Array.from(panels.children).filter((child) =>
        child.classList.contains("kdoc-tab"),
      );
      const index = sections.indexOf(parent);
      if (tabs && index >= 0) activateKdocTab(tabs, index);
    }
  }
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) {
    target.tabIndex = -1;
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), {
      once: true,
    });
  }
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
  // A same-document jump must be visible, not just a scroll: mark the revealed
  // block briefly so the reader can see where the link landed. The class is
  // presentation only and never enters the Publication bytes.
  const view = target.ownerDocument.defaultView;
  const schedule = view ? view.setTimeout.bind(view) : setTimeout;
  const cancel = view ? view.clearTimeout.bind(view) : clearTimeout;
  const previous = highlightTimers.get(target);
  if (previous !== undefined) cancel(previous);
  target.classList.add(ANCHOR_HIGHLIGHT);
  highlightTimers.set(
    target,
    schedule(() => {
      target.classList.remove(ANCHOR_HIGHLIGHT);
      highlightTimers.delete(target);
    }, 2400),
  );
}
