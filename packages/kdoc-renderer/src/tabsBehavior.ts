// 横向页签（tabs）行为层：共享渲染器输出静态的顶栏 + 面板结构，本模块是
// 读者端/admin 预览等非 React 表面的唯一一方切换行为。只切换 `hidden` 与
// aria 状态，不解释内容；编辑器里的同一结构由 TabsNodeView 提供交互。

const BAR = ".kdoc-tabs-bar";
const BUTTON = ".kdoc-tab-btn";
const PANELS = ".kdoc-tabs-panels";
const PANEL = ".kdoc-tab";

// 不用 instanceof Element：测试与宿主可能存在多 realm DOM（与
// excerptPopover.ts 的 elementOf 同款 duck typing）。
const elementOf = (target: EventTarget | null): Element | null =>
  target && typeof (target as Element).closest === "function"
    ? (target as Element)
    : null;

export function activateKdocTab(tabs: HTMLElement, index: number): void {
  const bar = tabs.querySelector<HTMLElement>(":scope > " + BAR);
  const panels = tabs.querySelector<HTMLElement>(":scope > " + PANELS);
  if (!bar || !panels) return;
  if (!Number.isInteger(index) || index < 0) return;
  const buttons = Array.from(
    bar.querySelectorAll<HTMLElement>(":scope > " + BUTTON),
  );
  const sections = Array.from(
    panels.querySelectorAll<HTMLElement>(":scope > " + PANEL),
  );
  if (index >= sections.length) return;
  buttons.forEach((button, position) => {
    const selected = position === index;
    if (button.getAttribute("aria-selected") !== (selected ? "true" : "false"))
      button.setAttribute("aria-selected", selected ? "true" : "false");
    if (selected) button.removeAttribute("tabindex");
    else if (button.getAttribute("tabindex") !== "-1")
      button.setAttribute("tabindex", "-1");
  });
  sections.forEach((section, position) => {
    if (position === index) section.removeAttribute("hidden");
    else if (!section.hasAttribute("hidden"))
      section.setAttribute("hidden", "");
  });
}

/**
 * Attach the horizontal tab behaviour to one rendered container.
 * Returns the cleanup function (listeners are never left behind).
 */
export function attachKdocTabs(container: HTMLElement): () => void {
  const onClick = (event: Event) => {
    const button = elementOf(event.target)?.closest<HTMLElement>(BUTTON);
    if (!button) return;
    const tabs = button.closest<HTMLElement>(".kdoc-tabs");
    if (!tabs) return;
    const index = Number(button.getAttribute("data-kdoc-tab"));
    if (!Number.isInteger(index)) return;
    event.preventDefault();
    activateKdocTab(tabs, index);
  };
  container.addEventListener("click", onClick);
  return () => container.removeEventListener("click", onClick);
}
