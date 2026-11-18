import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Editor } from "@tiptap/core";
import { activeTocIdByScroll, type DocumentTocItem } from "../../core/toc.ts";
import { Button } from "@docfabric/ui/components/button";
import { EditorIcon } from "./EditorIcon.tsx";

interface FloatingLayout {
  top: number;
  right: number;
  maxHeight: number;
  maxWidth: number;
  wide: boolean;
}

function resolveStage(stageElement: HTMLElement | null): HTMLElement | null {
  return stageElement?.closest<HTMLElement>(".editor-canvas") ?? stageElement;
}

function resolveHeadingElement(
  editor: Editor,
  item: DocumentTocItem,
): HTMLElement | null {
  if (editor.isDestroyed) return null;
  if (item.blockId) {
    const byId = editor.view.dom.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(item.blockId)}"]`,
    );
    if (byId) return byId;
  }
  if (item.pos !== null) {
    try {
      const dom = editor.view.nodeDOM(item.pos);
      if (dom instanceof HTMLElement) return dom;
    } catch {
      return null;
    }
  }
  return null;
}

function sameLayout(
  a: FloatingLayout | null,
  b: FloatingLayout | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.maxHeight === b.maxHeight &&
    a.maxWidth === b.maxWidth &&
    a.wide === b.wide
  );
}

export function DocumentToc({
  editor,
  stageElement,
  items,
}: {
  editor: Editor;
  stageElement: HTMLElement | null;
  items: readonly DocumentTocItem[];
}) {
  const navId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const userToggledRef = useRef(false);
  const manualActiveUntilRef = useRef(0);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    const stage = resolveStage(stageElement);
    const width =
      stage?.clientWidth ||
      (typeof window !== "undefined" ? window.innerWidth : 1024);
    return items.length === 0 || width < 768;
  });
  const [activeId, setActiveId] = useState<string | null>(
    () => items[0]?.id ?? null,
  );
  const [layout, setLayout] = useState<FloatingLayout | null>(null);

  const updateCollapsed = useCallback((next: boolean) => {
    userToggledRef.current = true;
    setCollapsed(next);
  }, []);

  useLayoutEffect(() => {
    const stage = resolveStage(stageElement);
    if (!stage) {
      setLayout(null);
      return;
    }

    let raf = 0;
    const place = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        setLayout((prev) => (prev === null ? prev : null));
        return;
      }
      const isCanvas = stage.classList.contains("editor-canvas");
      const contentWidth = stage.clientWidth || rect.width;
      const contentRight = isCanvas ? rect.left + contentWidth : rect.right;
      const top = Math.max(8, Math.round(rect.top + 14));
      const right = Math.max(
        8,
        Math.round(window.innerWidth - contentRight + 14),
      );
      const visibleBottom = Math.min(rect.bottom, window.innerHeight);
      const maxHeight = Math.max(
        160,
        Math.min(440, Math.round(visibleBottom - top - 14)),
      );
      const maxWidth = Math.max(
        180,
        Math.min(236, Math.round(contentWidth - 24)),
      );
      const wide = contentWidth >= 768;
      const next: FloatingLayout = { top, right, maxHeight, maxWidth, wide };
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    };

    const schedulePlace = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        place();
      });
    };

    place();
    const observer = new ResizeObserver(schedulePlace);
    observer.observe(stage);
    if (stageElement && stageElement !== stage) observer.observe(stageElement);
    window.addEventListener("resize", schedulePlace);
    document.addEventListener("scroll", schedulePlace, true);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", schedulePlace);
      document.removeEventListener("scroll", schedulePlace, true);
    };
  }, [editor, stageElement]);

  // Keep auto expand/collapse responsive until the user takes manual control.
  useEffect(() => {
    if (userToggledRef.current) return;
    const wide = layout ? layout.wide : window.innerWidth >= 768;
    setCollapsed(items.length === 0 || !wide);
  }, [items.length, layout]);

  const syncActive = useCallback(() => {
    if (Date.now() < manualActiveUntilRef.current) return;
    if (items.length === 0) {
      setActiveId(null);
      return;
    }
    const stage = resolveStage(stageElement);
    const entries: { id: string; top: number }[] = [];
    for (const item of items) {
      const el = resolveHeadingElement(editor, item);
      if (el) {
        entries.push({ id: item.id, top: el.getBoundingClientRect().top });
      }
    }
    if (entries.length === 0) {
      setActiveId(items[0].id);
      return;
    }
    const stageRect = stage?.getBoundingClientRect();
    const viewportTop = stageRect ? stageRect.top : 0;
    const viewportBottom = stageRect ? stageRect.bottom : window.innerHeight;
    if (
      stage &&
      stage.scrollHeight > stage.clientHeight + 2 &&
      stage.scrollHeight - stage.scrollTop - stage.clientHeight <= 4
    ) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].top <= viewportBottom) {
          setActiveId(entries[i].id);
          return;
        }
      }
    }
    setActiveId(activeTocIdByScroll(entries, viewportTop, 84));
  }, [editor, items, stageElement]);

  useEffect(() => {
    syncActive();
    const stage = resolveStage(stageElement);
    let raf = 0;
    const scheduleSync = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncActive();
      });
    };
    stage?.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      stage?.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [stageElement, syncActive]);

  const handleNavigate = (item: DocumentTocItem) => {
    manualActiveUntilRef.current = Date.now() + 650;
    setActiveId(item.id);
    const target = resolveHeadingElement(editor, item);
    if (!target) return;
    for (
      let parent = target.parentElement;
      parent && parent !== editor.view.dom;
      parent = parent.parentElement
    ) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  if (!layout) return null;

  const style: CSSProperties = {
    top: layout.top,
    right: layout.right,
    maxHeight: layout.maxHeight,
    maxWidth: layout.maxWidth,
  };

  return (
    <aside
      className="editor-toc"
      data-testid="editor-toc"
      data-toc-collapsed={collapsed ? "true" : "false"}
      aria-label="文档内容目录"
      style={style}
    >
      {collapsed ? (
        <Button
          ref={toggleRef}
          type="button"
          variant="ghost"
          size="sm"
          className="editor-toc-pill"
          data-testid="editor-toc-toggle"
          aria-expanded={false}
          aria-controls={navId}
          aria-label={
            items.length > 0 ? `目录${items.length}（展开）` : "目录（展开）"
          }
          title="展开文档目录"
          onClick={() => updateCollapsed(false)}
        >
          <EditorIcon name="outline" size={14} />
          <span>目录</span>
          {items.length > 0 && (
            <span className="editor-toc-count" aria-hidden="true">
              {items.length}
            </span>
          )}
        </Button>
      ) : (
        <div
          className="editor-toc-panel"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              updateCollapsed(true);
              requestAnimationFrame(() => toggleRef.current?.focus());
            }
          }}
        >
          <div className="editor-toc-header">
            <div className="editor-toc-title-row">
              <EditorIcon name="outline" size={14} />
              <span className="editor-toc-title">内容目录</span>
              {items.length > 0 && (
                <span className="editor-toc-count" aria-hidden="true">
                  {items.length}
                </span>
              )}
            </div>
            <Button
              ref={toggleRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              className="editor-toc-collapse"
              data-testid="editor-toc-toggle"
              aria-expanded={true}
              aria-controls={navId}
              aria-label="收起文档目录"
              title="收起目录"
              onClick={() => updateCollapsed(true)}
            >
              <EditorIcon name="chevron-down" size={14} />
            </Button>
          </div>
          <nav id={navId} className="editor-toc-body" aria-label="文档标题导航">
            {items.length === 0 ? (
              <p className="editor-toc-empty" data-testid="editor-toc-empty">
                暂无标题
              </p>
            ) : (
              <ul className="editor-toc-list">
                {items.map((item) => {
                  const isActive = item.id === activeId;
                  return (
                    <li key={item.id} className="editor-toc-li">
                      <Button
                        type="button"
                        variant="ghost"
                        className={`editor-toc-item${isActive ? " is-active" : ""}`}
                        data-toc-item=""
                        data-toc-level={item.level}
                        data-toc-block-id={item.blockId ?? undefined}
                        aria-current={isActive ? "location" : undefined}
                        style={{ paddingLeft: `${10 + item.depth * 12}px` }}
                        title={item.text}
                        onClick={() => handleNavigate(item)}
                      >
                        <span className="editor-toc-level">H{item.level}</span>
                        <span className="editor-toc-text">{item.text}</span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </nav>
        </div>
      )}
    </aside>
  );
}
