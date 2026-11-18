import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@docfabric/ui/components/sheet";

const drawerQuery = "(max-width: 1279px)";

export function useEditorProperties(available = true) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(
    () => window.matchMedia(drawerQuery).matches,
  );
  const [inlineOpen, setInlineOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(drawerQuery);
    const change = () => {
      setCompact(media.matches);
      setDrawerOpen(false);
    };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);

  const open = available && (compact ? drawerOpen : inlineOpen);
  const drawer = open && compact;
  function close() {
    if (compact) setDrawerOpen(false);
    else {
      setInlineOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }
  function toggle() {
    if (compact) setDrawerOpen(!drawerOpen);
    else setInlineOpen(!inlineOpen);
  }

  return { id, trigger, open, drawer, close, toggle };
}

type PropertiesState = ReturnType<typeof useEditorProperties>;

export function EditorPropertiesToggle({ panel }: { panel: PropertiesState }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="editor-action"
      aria-expanded={panel.open}
      aria-controls={panel.open ? panel.id : undefined}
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
        className="editor-icon-button"
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`收起${title}`}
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
