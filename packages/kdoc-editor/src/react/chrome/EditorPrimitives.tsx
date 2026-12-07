import * as React from "react";
import { createPortal } from "react-dom";
import {
  getActiveElementInRoot,
  isEventInsideNode,
  resolvePortalContainer,
} from "../../core/domRoot.ts";

/**
 * Portal 挂载容器上下文：由 `KdocEditor` 舞台根节点提供（在 Shadow DOM 中自动解析为
 * ShadowRoot 内部的 `.kdoc-editor-portals` 层；普通 DOM 中回退到 `document.body`）。
 */
export const KdocEditorPortalContext = React.createContext<HTMLElement | null>(
  null,
);

export function useKdocEditorPortalContainer(
  anchorEl?: HTMLElement | null,
): HTMLElement | null {
  const fromContext = React.useContext(KdocEditorPortalContext);
  if (fromContext) return fromContext;
  if (anchorEl) return resolvePortalContainer(anchorEl);
  if (typeof document !== "undefined") return document.body;
  return null;
}

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");

export type EditorUiButtonVariant =
  | "default"
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive"
  | "link";

export type EditorUiButtonSize =
  "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm";

export interface EditorUiButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: EditorUiButtonVariant;
  size?: EditorUiButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, EditorUiButtonProps>(
  function Button(
    {
      className,
      variant = "default",
      size = "default",
      type = "button",
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        data-variant={variant}
        data-size={size}
        className={cx(
          "kdoc-ui-btn",
          `kdoc-ui-btn--${variant}`,
          `kdoc-ui-btn--size-${size}`,
          className,
        )}
        {...props}
      />
    );
  },
);

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(function Input({ className, ...props }, ref) {
  return (
    <input ref={ref} className={cx("kdoc-ui-input", className)} {...props} />
  );
});

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cx("kdoc-ui-textarea", className)}
      {...props}
    />
  );
});

export const Label = React.forwardRef<
  HTMLLabelElement,
  React.LabelHTMLAttributes<HTMLLabelElement>
>(function Label({ className, ...props }, ref) {
  return (
    <label ref={ref} className={cx("kdoc-ui-label", className)} {...props} />
  );
});

export interface EditorUiBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "secondary" | "outline" | "destructive";
}

export function Badge({
  className,
  variant = "default",
  ...props
}: EditorUiBadgeProps) {
  return (
    <span
      data-variant={variant}
      className={cx("kdoc-ui-badge", `kdoc-ui-badge--${variant}`, className)}
      {...props}
    />
  );
}

export interface EditorUiAlertProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "destructive";
}

export function Alert({
  className,
  variant = "default",
  ...props
}: EditorUiAlertProps) {
  return (
    <div
      role="alert"
      data-variant={variant}
      className={cx("kdoc-ui-alert", `kdoc-ui-alert--${variant}`, className)}
      {...props}
    />
  );
}

export function AlertDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx("kdoc-ui-alert-description", className)} {...props} />
  );
}

export interface EditorUiSwitchProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange"
> {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}

export const Switch = React.forwardRef<HTMLButtonElement, EditorUiSwitchProps>(
  function Switch(
    {
      className,
      checked = false,
      disabled,
      onCheckedChange,
      onClick,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        data-state={checked ? "checked" : "unchecked"}
        disabled={disabled}
        className={cx("kdoc-ui-switch", className)}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented && !disabled) {
            onCheckedChange?.(!checked);
          }
        }}
        {...props}
      >
        <span className="kdoc-ui-switch-thumb" aria-hidden="true" />
      </button>
    );
  },
);

/* ── Self-contained Select (zero native HTML select tag, Shadow DOM Portal safe) ── */

interface SelectContextValue {
  value: string;
  open: boolean;
  disabled: boolean;
  listboxId: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  labelsByValue: Map<string, React.ReactNode>;
  setOpen: (next: boolean) => void;
  selectValue: (next: string) => void;
}

const SelectContext = React.createContext<SelectContextValue | null>(null);

function extractSelectLabels(
  children: React.ReactNode,
  map: Map<string, React.ReactNode>,
): void {
  React.Children.forEach(children, (child) => {
    if (
      !React.isValidElement<{ value?: unknown; children?: React.ReactNode }>(
        child,
      )
    ) {
      return;
    }
    if (child.type === SelectItem && typeof child.props.value === "string") {
      map.set(child.props.value, child.props.children);
    }
    if (child.props.children) {
      extractSelectLabels(child.props.children, map);
    }
  });
}

export interface EditorUiSelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}

export function Select({
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  disabled = false,
  open: controlledOpen,
  onOpenChange,
  children,
}: EditorUiSelectProps) {
  const [uncontrolledValue, setUncontrolledValue] =
    React.useState(defaultValue);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const listboxId = React.useId();

  const value =
    controlledValue !== undefined ? controlledValue : uncontrolledValue;
  const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (disabled && next) return;
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, disabled, onOpenChange],
  );

  const selectValue = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    },
    [controlledValue, onValueChange, setOpen],
  );

  const labelsByValue = React.useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    extractSelectLabels(children, map);
    return map;
  }, [children]);

  React.useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        isEventInsideNode(event, triggerRef.current) ||
        isEventInsideNode(event, contentRef.current)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, setOpen]);

  const ctx = React.useMemo<SelectContextValue>(
    () => ({
      value,
      open,
      disabled,
      listboxId,
      triggerRef,
      contentRef,
      labelsByValue,
      setOpen,
      selectValue,
    }),
    [disabled, labelsByValue, listboxId, open, selectValue, setOpen, value],
  );

  return (
    <SelectContext.Provider value={ctx}>{children}</SelectContext.Provider>
  );
}

export interface EditorUiSelectTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  size?: "sm" | "default";
}

export const SelectTrigger = React.forwardRef<
  HTMLButtonElement,
  EditorUiSelectTriggerProps
>(function SelectTrigger(
  { className, size = "default", children, onClick, ...props },
  ref,
) {
  const ctx = React.useContext(SelectContext);
  const mergedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      if (ctx) ctx.triggerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ctx, ref],
  );

  return (
    <button
      ref={mergedRef}
      type="button"
      role="combobox"
      aria-expanded={ctx?.open ?? false}
      aria-controls={ctx?.listboxId}
      disabled={ctx?.disabled || props.disabled}
      data-size={size}
      className={cx(
        "kdoc-ui-select-trigger",
        `kdoc-ui-select-trigger--${size}`,
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && ctx) {
          ctx.setOpen(!ctx.open);
        }
      }}
      {...props}
    >
      <span className="kdoc-ui-select-trigger-value">{children}</span>
      <span className="kdoc-ui-select-chevron" aria-hidden="true">
        ▾
      </span>
    </button>
  );
});

export function SelectValue({ placeholder }: { placeholder?: string }) {
  const ctx = React.useContext(SelectContext);
  if (!ctx) return <>{placeholder ?? null}</>;
  const label = ctx.labelsByValue.get(ctx.value);
  if (label !== undefined && label !== null) {
    return <>{label}</>;
  }
  if (ctx.value) return <>{ctx.value}</>;
  return <span className="kdoc-ui-select-placeholder">{placeholder}</span>;
}

export function SelectContent({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const ctx = React.useContext(SelectContext);
  const portalContainer = useKdocEditorPortalContainer(ctx?.triggerRef.current);
  const [coords, setCoords] = React.useState<{
    top: number;
    left: number;
    minWidth: number;
  } | null>(null);

  React.useLayoutEffect(() => {
    if (!ctx?.open) {
      setCoords(null);
      return;
    }
    const updatePosition = () => {
      const rect = ctx.triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
      const minWidth = Math.max(rect.width, 160);
      const left = Math.max(8, Math.min(rect.left, vw - minWidth - 8));
      setCoords({
        top: rect.bottom + 4,
        left,
        minWidth,
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [ctx?.open, ctx?.triggerRef]);

  if (!ctx?.open || !portalContainer) return null;

  return createPortal(
    <div
      ref={ctx.contentRef}
      id={ctx.listboxId}
      role="listbox"
      className={cx("kdoc-ui-select-content", className)}
      style={
        coords
          ? {
              position: "fixed",
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              minWidth: `${coords.minWidth}px`,
            }
          : { position: "fixed", visibility: "hidden" }
      }
    >
      {children}
    </div>,
    portalContainer,
  );
}

export function SelectItem({
  value,
  disabled,
  className,
  children,
}: {
  value: string;
  disabled?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const ctx = React.useContext(SelectContext);
  const selected = ctx?.value === value;
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-selected={selected ? "true" : "false"}
      tabIndex={disabled ? -1 : 0}
      className={cx(
        "kdoc-ui-select-item",
        selected && "kdoc-ui-select-item--selected",
        disabled && "kdoc-ui-select-item--disabled",
        className,
      )}
      onClick={() => {
        if (!disabled) ctx?.selectValue(value);
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          ctx?.selectValue(value);
        }
      }}
    >
      <span className="kdoc-ui-select-check" aria-hidden="true">
        {selected ? "✓" : ""}
      </span>
      <span className="kdoc-ui-select-item-text">{children}</span>
    </div>
  );
}

/* ── Self-contained Accessible Dialog (Shadow DOM Portal 安全) ───────────── */

interface DialogContextValue {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
  hasTitle: boolean;
  setHasTitle: (next: boolean) => void;
  hasDescription: boolean;
  setHasDescription: (next: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue | null>(null);

export interface EditorUiDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}

export function Dialog({
  open = false,
  onOpenChange,
  children,
}: EditorUiDialogProps) {
  const titleId = React.useId();
  const descriptionId = React.useId();
  const [hasTitle, setHasTitle] = React.useState(false);
  const [hasDescription, setHasDescription] = React.useState(false);

  const ctx = React.useMemo<DialogContextValue>(
    () => ({
      open,
      onOpenChange,
      titleId,
      descriptionId,
      hasTitle,
      setHasTitle,
      hasDescription,
      setHasDescription,
    }),
    [descriptionId, hasDescription, hasTitle, onOpenChange, open, titleId],
  );

  return (
    <DialogContext.Provider value={ctx}>{children}</DialogContext.Provider>
  );
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

export interface EditorUiDialogContentProps extends React.HTMLAttributes<HTMLDivElement> {
  showCloseButton?: boolean;
  closeLabel?: string;
  size?: DialogSize;
  layout?: "panel" | "modal";
  unpositioned?: boolean;
  overlayClassName?: string;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeLabel = "关闭",
  size = "lg",
  layout = "panel",
  unpositioned = false,
  overlayClassName,
  onEscapeKeyDown,
  onCloseAutoFocus,
  ...props
}: EditorUiDialogContentProps) {
  const ctx = React.useContext(DialogContext);
  const portalContainer = useKdocEditorPortalContainer();
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    if (!ctx?.open) return;
    previousFocusRef.current = getActiveElementInRoot(
      portalContainer ?? document,
    );

    const rafId =
      typeof window !== "undefined"
        ? window.requestAnimationFrame(() => {
            const panel = panelRef.current;
            if (!panel) return;
            const firstFocusable =
              panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
            (firstFocusable ?? panel).focus({ preventScroll: true });
          })
        : 0;

    return () => {
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      let prevented = false;
      if (onCloseAutoFocus && typeof Event !== "undefined") {
        const fakeEvent = {
          defaultPrevented: false,
          preventDefault() {
            prevented = true;
            fakeEvent.defaultPrevented = true;
          },
        };
        onCloseAutoFocus(fakeEvent as unknown as Event);
      }
      if (!prevented) {
        const prev = previousFocusRef.current;
        if (prev && prev.isConnected && typeof prev.focus === "function") {
          prev.focus({ preventScroll: true });
        }
      }
      previousFocusRef.current = null;
    };
  }, [ctx?.open, onCloseAutoFocus, portalContainer]);

  React.useEffect(() => {
    if (!ctx?.open || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onEscapeKeyDown?.(event);
        if (!event.defaultPrevented) {
          ctx.onOpenChange?.(false);
        }
        return;
      }
      if (event.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter(
          (el) =>
            el.offsetParent !== null ||
            el === getActiveElementInRoot(panelRef.current),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = getActiveElementInRoot(panelRef.current);
        if (
          event.shiftKey &&
          (active === first || active === panelRef.current)
        ) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [ctx, onEscapeKeyDown]);

  if (!ctx?.open || !portalContainer) return null;

  return createPortal(
    <div
      className={cx("kdoc-ui-dialog-overlay", overlayClassName)}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          ctx.onOpenChange?.(false);
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        data-size={size}
        data-layout={layout}
        aria-labelledby={
          props["aria-labelledby"] ?? (ctx.hasTitle ? ctx.titleId : undefined)
        }
        aria-describedby={
          props["aria-describedby"] ??
          (ctx.hasDescription ? ctx.descriptionId : undefined)
        }
        className={cx(
          "kdoc-ui-dialog-content",
          `kdoc-ui-dialog-content--size-${size}`,
          unpositioned && "kdoc-ui-dialog-content--unpositioned",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <button
            type="button"
            className="kdoc-ui-dialog-close"
            aria-label={closeLabel}
            onClick={() => ctx.onOpenChange?.(false)}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>
    </div>,
    portalContainer,
  );
}

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("kdoc-ui-dialog-header", className)} {...props} />;
}

export function DialogTitle({
  className,
  id,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  const ctx = React.useContext(DialogContext);
  React.useEffect(() => {
    ctx?.setHasTitle(true);
    return () => ctx?.setHasTitle(false);
  }, [ctx]);
  return (
    <h2
      id={id ?? ctx?.titleId}
      className={cx("kdoc-ui-dialog-title", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  id,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  const ctx = React.useContext(DialogContext);
  React.useEffect(() => {
    ctx?.setHasDescription(true);
    return () => ctx?.setHasDescription(false);
  }, [ctx]);
  return (
    <p
      id={id ?? ctx?.descriptionId}
      className={cx("kdoc-ui-dialog-description", className)}
      {...props}
    />
  );
}

export function DialogBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("kdoc-ui-dialog-body", className)} {...props} />;
}

export function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("kdoc-ui-dialog-footer", className)} {...props} />;
}
