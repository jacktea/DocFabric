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
import {
  activeTocIdByScroll,
  computeTocFloatingLayout,
  type DocumentTocItem,
  type TocFloatingLayout,
} from "../../core/toc.ts";
import { isEventInsideNode } from "../../core/domRoot.ts";
import { revealTabSection } from "../../core/tabsNodeView.ts";
import { Button } from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";

function resolveStage(stageElement: HTMLElement | null): HTMLElement | null {
  return stageElement?.closest<HTMLElement>(".editor-canvas") ?? stageElement;
}

function resolvePageElement(
  stageElement: HTMLElement | null,
  stage: HTMLElement | null,
): HTMLElement | null {
  return (
    stageElement?.closest<HTMLElement>(".editor-page") ??
    stage?.querySelector<HTMLElement>(".editor-page") ??
    null
  );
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
  a: TocFloatingLayout | null,
  b: TocFloatingLayout | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.maxHeight === b.maxHeight &&
    a.maxWidth === b.maxWidth &&
    a.wide === b.wide &&
    a.rightGutter === b.rightGutter &&
    a.overlay === b.overlay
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
  const asideRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const manualActiveUntilRef = useRef(0);

  // 编辑器的内容目录默认收起，仅在用户主动点击「目录」胶囊时展开。
  const [collapsed, setCollapsed] = useState<boolean>(true);
  const [activeId, setActiveId] = useState<string | null>(
    () => items[0]?.id ?? null,
  );
  const [layout, setLayout] = useState<TocFloatingLayout | null>(null);

  const updateCollapsed = useCallback((next: boolean) => {
    setCollapsed(next);
  }, []);

  useLayoutEffect(() => {
    const stage = resolveStage(stageElement);
    if (!stage) {
      setLayout(null);
      return;
    }
    const pageEl = resolvePageElement(stageElement, stage);

    let raf = 0;
    const place = () => {
      const rect = stage.getBoundingClientRect();
      const pageRect = pageEl ? pageEl.getBoundingClientRect() : null;
      const next = computeTocFloatingLayout({
        stageRect: rect,
        clientWidth: stage.clientWidth,
        isCanvas: stage.classList.contains("editor-canvas"),
        pageRect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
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
    if (pageEl && pageEl !== stage && pageEl !== stageElement) {
      observer.observe(pageEl);
    }
    window.addEventListener("resize", schedulePlace);
    document.addEventListener("scroll", schedulePlace, true);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", schedulePlace);
      document.removeEventListener("scroll", schedulePlace, true);
    };
  }, [editor, stageElement]);

  useEffect(() => {
    if (collapsed || !layout?.overlay) return;
    const handleOutsidePointer = (event: Event) => {
      if (isEventInsideNode(event, asideRef.current)) {
        return;
      }
      updateCollapsed(true);
    };
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    document.addEventListener("mousedown", handleOutsidePointer, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
      document.removeEventListener("mousedown", handleOutsidePointer, true);
    };
  }, [collapsed, layout?.overlay, updateCollapsed]);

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
    if (target) {
      // 标题落在折叠块或隐藏页签面板里时先展开，否则滚动定位无效。
      revealTabSection(target);
      for (
        let parent = target.parentElement;
        parent && parent !== editor.view.dom;
        parent = parent.parentElement
      ) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    if (layout?.overlay) {
      updateCollapsed(true);
    }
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
      ref={asideRef}
      className="editor-toc"
      data-testid="editor-toc"
      data-toc-collapsed={collapsed ? "true" : "false"}
      data-toc-overlay={layout.overlay ? "true" : "false"}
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
                        {item.number && (
                          <span className="editor-toc-number">
                            {item.number}
                          </span>
                        )}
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
