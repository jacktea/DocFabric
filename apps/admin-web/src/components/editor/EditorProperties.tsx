import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@docfabric/ui/components/sheet";
import {
  INLINE_INSPECTOR_MIN_WIDTH,
  useContainerBreakpoint,
} from "../layout/useContainerBreakpoint.ts";

export function useEditorProperties(
  available = true,
  defaultOpen = false,
  containerRef?: RefObject<HTMLElement | null>,
) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const compact = useContainerBreakpoint(
    containerRef,
    INLINE_INSPECTOR_MIN_WIDTH,
  );
  const [inlineOpen, setInlineOpen] = useState(defaultOpen);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [compact]);

  const restoreTriggerFocus = () => {
    const focusTrigger = () => {
      trigger.current?.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(focusTrigger);
    } else {
      focusTrigger();
    }
  };

  const open = available && (compact ? drawerOpen : inlineOpen);
  const drawer = open && compact;
  function close() {
    if (compact) {
      setDrawerOpen(false);
      restoreTriggerFocus();
    } else {
      setInlineOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }
  function dismiss() {
    setDrawerOpen(false);
    setInlineOpen(false);
  }
  function toggle() {
    if (compact) setDrawerOpen(!drawerOpen);
    else setInlineOpen(!inlineOpen);
  }

  return { id, trigger, open, drawer, compact, close, dismiss, toggle };
}

type PropertiesState = ReturnType<typeof useEditorProperties>;

export function EditorPropertiesToggle({ panel }: { panel: PropertiesState }) {
  return (
    <Button
      type="button"
      variant={panel.open ? "secondary" : "ghost"}
      size="xs"
      aria-expanded={panel.open}
      aria-controls={panel.open ? panel.id : undefined}
      data-testid="editor-properties-toggle"
      onClick={panel.toggle}
      ref={panel.trigger}
    >
      属性
    </Button>
  );
}

export function EditorProperties({
  panel,
  title,
  children,
}: {
  panel: PropertiesState;
  title: string;
  children: ReactNode;
}) {
  if (!panel.open) return null;

  const header = (
    <header className="editor-properties-header">
      <h2 id={`${panel.id}-title`}>{title}</h2>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`收起${title}`}
        data-testid="editor-properties-close"
        onClick={panel.close}
      >
        <ConsoleIcon name="close" size={16} />
      </Button>
    </header>
  );

  if (panel.drawer) {
    return (
      <Sheet
        open
        onOpenChange={(nextOpen) => {
          if (!nextOpen) panel.close();
        }}
      >
        <SheetContent
          id={panel.id}
          side="right"
          showCloseButton={false}
          className="editor-properties"
          data-drawer=""
          aria-labelledby={`${panel.id}-title`}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            panel.trigger.current?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">{title}</SheetTitle>
          {header}
          <div className="editor-properties-body">{children}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <div
      id={panel.id}
      role="complementary"
      aria-labelledby={`${panel.id}-title`}
      className="editor-properties"
    >
      {header}
      <div className="editor-properties-body">{children}</div>
    </div>
  );
}
