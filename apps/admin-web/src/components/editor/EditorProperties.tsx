import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EditorIcon } from "@docfabric/kdoc-editor/react";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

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
    <button
      type="button"
      className="editor-action"
      aria-expanded={panel.open}
      aria-controls={panel.open ? panel.id : undefined}
      onClick={panel.toggle}
      ref={panel.trigger}
    >
      属性
    </button>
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
  const contentRef = useDialogAccessibility({
    active: panel.drawer,
    onClose: panel.close,
  });

  if (!panel.open) return null;

  return (
    <>
      {panel.drawer && (
        <div
          aria-hidden="true"
          className="editor-properties-backdrop"
          onClick={panel.close}
        />
      )}
      <div
        ref={contentRef}
        id={panel.id}
        role={panel.drawer ? "dialog" : "complementary"}
        aria-modal={panel.drawer || undefined}
        aria-labelledby={`${panel.id}-title`}
        className="editor-properties"
        data-drawer={panel.drawer || undefined}
      >
        <header className="editor-properties-header">
          <h2 id={`${panel.id}-title`}>{title}</h2>
          <button
            className="editor-icon-button"
            type="button"
            aria-label={`收起${title}`}
            onClick={panel.close}
          >
            <EditorIcon name="x" size={16} />
          </button>
        </header>
        <div className="editor-properties-body">{children}</div>
      </div>
    </>
  );
}
