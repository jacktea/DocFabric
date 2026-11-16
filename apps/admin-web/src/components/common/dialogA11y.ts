import { useEffect, useRef, type RefObject } from "react";
import { isFocusableElement } from "./listStates.ts";

// 手写浮层（fixed overlay）的键盘焦点收敛实现（P2-T013，原型 D2 规则）：
// 1. 打开时焦点移入浮层内首个可聚焦元素（已有 autoFocus 的输入不抢占）；
// 2. Tab / Shift+Tab 在浮层内循环，焦点不落到背景；
// 3. Esc 触发关闭；
// 4. 关闭后焦点恢复到打开前触发元素。
// 原生 <dialog>.showModal()（EditorDialog）由浏览器提供同等行为，不走本 hook。

/**
 * 嵌套浮层栈（P2-T040）：document 级 keydown 监听按注册顺序执行，后开的
 * 全屏查看器无法抢在已打开的选择器之前处理 Esc。栈让只有最上层浮层响应
 * Esc/Tab，关闭后下层选择器保持原状。
 */
const overlayStack: symbol[] = [];

/** 浮层内容器内的可聚焦元素（DOM 顺序）。 */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, [tabindex]",
  );
  return Array.from(candidates).filter((el) =>
    isFocusableElement({
      tag: el.tagName,
      disabled:
        el instanceof HTMLButtonElement ||
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
          ? el.disabled
          : false,
      hidden:
        el.getAttribute("aria-hidden") === "true" ||
        el.getAttribute("type") === "hidden" ||
        !(
          el.offsetWidth > 0 ||
          el.offsetHeight > 0 ||
          el.getClientRects().length > 0
        ),
      tabIndex: el.tabIndex,
    }),
  );
}

export interface DialogAccessibilityOptions {
  onClose: () => void;
  /**
   * 浮层是否处于打开状态。父组件条件挂载（{open && <Modal/>}）的浮层全程为 true；
   * 自渲染 null 的常驻弹窗（isOpen prop）在关闭期间传 false，打开时接管焦点。
   */
  active?: boolean;
  /** 传 false 时仅接管 Esc 与 Tab 循环，不改开闭焦点位置。 */
  moveFocusOnOpen?: boolean;
}

/**
 * 给手写 overlay 容器（role="dialog" 的那层 div）接入键盘焦点行为。
 * 用法：const overlayRef = useDialogAccessibility({ onClose });
 *       <div ref={overlayRef} role="dialog" aria-modal="true" ...>
 */
export function useDialogAccessibility({
  onClose,
  active = true,
  moveFocusOnOpen = true,
}: DialogAccessibilityOptions): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // 恢复目标在渲染期捕获（DOM 插入与 autoFocus 生效之前）——effect 时机已经
  // 晚于 React 的 autoFocus，会把浮层内部元素误记为"打开前焦点"。
  const restoreRef = useRef<HTMLElement | null>(null);
  const capturedRef = useRef(false);
  if (typeof document !== "undefined") {
    if (active && !capturedRef.current) {
      restoreRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      capturedRef.current = true;
    } else if (!active) {
      capturedRef.current = false;
    }
  }

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    // 注册顺序不等于层级顺序：只有栈顶浮层处理键盘。
    const stackId = Symbol("overlay");
    overlayStack.push(stackId);
    if (moveFocusOnOpen && container) {
      // React autoFocus 的元素挂载时已获得焦点；仅在无焦点时移入首个可聚焦元素。
      if (!container.contains(document.activeElement)) {
        getFocusableElements(container)[0]?.focus();
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // 嵌套查看器打开时，下层选择器不响应 Esc/Tab。
      if (overlayStack[overlayStack.length - 1] !== stackId) return;
      // Native dialogs use the browser top layer and handle their own focus.
      if (document.activeElement?.closest("dialog[open]")) return;
      // UiSelect mounts its own focused listbox outside the containing dialog.
      if (
        event.target instanceof Element &&
        !container?.contains(event.target) &&
        event.target.closest('[role="listbox"]')
      )
        return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      const host = containerRef.current;
      if (event.key !== "Tab" || !host) return;
      const focusables = getFocusableElements(host);
      if (!focusables.length) return;
      const activeEl = document.activeElement;
      if (!(activeEl instanceof Node) || !host.contains(activeEl)) {
        event.preventDefault();
        focusables[0].focus();
        return;
      }
      if (event.shiftKey && activeEl === focusables[0]) {
        event.preventDefault();
        focusables[focusables.length - 1].focus();
      } else if (
        !event.shiftKey &&
        activeEl === focusables[focusables.length - 1]
      ) {
        event.preventDefault();
        focusables[0].focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const index = overlayStack.lastIndexOf(stackId);
      if (index >= 0) overlayStack.splice(index, 1);
      const target = restoreRef.current;
      if (target && target.isConnected !== false) {
        target.focus({ preventScroll: true });
      }
    };
    // 焦点恢复目标是打开前的元素；onClose 经 ref 取最新，避免陈旧闭包。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, moveFocusOnOpen]);
  return containerRef;
}
