import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FormEvent, KeyboardEvent, MouseEvent } from "react";
import {
  projectSearchService,
  type ProjectSearchHit,
  type ProjectSearchResult,
} from "../../services/searchService.ts";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { errorStatus } from "../common/listStates.ts";
import { HighlightText } from "./HighlightText.tsx";
import {
  projectSearchHitHref,
  projectSearchHref,
  searchKindCopy,
} from "./searchNavigation.ts";

interface ProjectQuickSearchProps {
  project: Project;
  demo: boolean;
}

type QuickSearchState =
  | { kind: "idle" | "loading" }
  | { kind: "error"; status?: number }
  | { kind: "results"; query: string; result: ProjectSearchResult };

const limit = 6;
const triggerLabel = "搜索知识、FAQ、API…";

const hitStatusCopy: Record<string, { label: string; className: string }> = {
  draft: {
    label: "草稿",
    className: "border-blue-200 bg-blue-50 text-blue-700",
  },
  in_review: {
    label: "审核中",
    className: "border-amber-200 bg-amber-50 text-amber-700",
  },
  approved: {
    label: "已批准",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  archived: {
    label: "已归档",
    className:
      "border-[var(--console-line)] bg-[var(--console-hover)] text-[var(--console-muted)]",
  },
};

function hitStatusBadge(hit: ProjectSearchHit) {
  if (hit.kind === "api_contract") {
    return hit.lifecycle === "archived"
      ? {
          label: "已归档",
          className:
            "border-[var(--console-line)] bg-[var(--console-hover)] text-[var(--console-muted)]",
        }
      : {
          label: "已启用",
          className: "border-emerald-200 bg-emerald-50 text-emerald-700",
        };
  }
  return hit.editorialState ? hitStatusCopy[hit.editorialState] : undefined;
}

function hitMetaSummary(hit: ProjectSearchHit): string {
  const kind = searchKindCopy[hit.kind];
  if (hit.kind === "api_contract") {
    const parts = [kind.label];
    if (hit.apiVersion) parts.push(`v${hit.apiVersion}`);
    if (
      hit.definitionRevision !== null &&
      hit.definitionRevision !== undefined
    ) {
      parts.push(`#${hit.definitionRevision}`);
    }
    return parts.join(" · ");
  }
  const parts = [hit.kind === "faq" ? "项目 FAQ" : kind.label];
  if (hit.locale) parts.push(hit.locale);
  if (hit.spaceId) parts.push(hit.spaceId);
  return parts.join(" · ");
}

export function ProjectQuickSearch({ project, demo }: ProjectQuickSearchProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const desktopPanelRef = useRef<HTMLDivElement>(null);
  const mobileLauncherRef = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const lastSubmittedRef = useRef("");
  const suppressFocusReopenRef = useRef(false);
  const desktopPanelId = useId();

  const [input, setInput] = useState("");
  const [state, setState] = useState<QuickSearchState>({ kind: "idle" });
  const [desktopPanelDismissed, setDesktopPanelDismissed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const desktopOpen = !desktopPanelDismissed && state.kind !== "idle";

  const dismissDesktopPanel = useCallback((returnFocus = false) => {
    setDesktopPanelDismissed(true);
    if (returnFocus) {
      suppressFocusReopenRef.current = true;
      desktopInputRef.current?.focus();
    }
  }, []);

  const reopenDesktopPanelIfReady = useCallback(() => {
    if (
      state.kind !== "idle" &&
      input.trim() &&
      input.trim() === lastSubmittedRef.current
    ) {
      setDesktopPanelDismissed(false);
    }
  }, [input, state.kind]);

  const closeAllPanels = useCallback(() => {
    setDesktopPanelDismissed(true);
    setMobileOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      pending.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!desktopOpen && !mobileOpen) return;
    window.addEventListener("hashchange", closeAllPanels);
    return () => window.removeEventListener("hashchange", closeAllPanels);
  }, [desktopOpen, mobileOpen, closeAllPanels]);

  useEffect(() => {
    if (!desktopOpen) return;
    const handlePointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        containerRef.current &&
        !containerRef.current.contains(target)
      ) {
        dismissDesktopPanel();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [desktopOpen, dismissDesktopPanel]);

  async function runSearch() {
    const query = input.trim();
    if (!query) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    lastSubmittedRef.current = query;
    setDesktopPanelDismissed(false);
    setState({ kind: "loading" });
    try {
      const result = await projectSearchService(demo).search(
        project.id,
        { q: query, limit },
        request.signal,
      );
      if (!request.signal.aborted) {
        setState({ kind: "results", query, result });
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setState({ kind: "error", status: errorStatus(error) });
      }
    }
  }

  function handleInputChange(next: string) {
    setInput(next);
    if (next.trim() !== lastSubmittedRef.current) {
      pending.current?.abort();
      lastSubmittedRef.current = "";
      setState({ kind: "idle" });
      setDesktopPanelDismissed(false);
    }
  }

  function clearInput(focusTarget: "desktop" | "mobile") {
    pending.current?.abort();
    lastSubmittedRef.current = "";
    setInput("");
    setState({ kind: "idle" });
    setDesktopPanelDismissed(false);
    if (focusTarget === "desktop") {
      desktopInputRef.current?.focus();
    }
  }

  function handleDesktopSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runSearch();
  }

  function handleDesktopInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (desktopOpen) {
        event.preventDefault();
        dismissDesktopPanel();
      } else if (input) {
        event.preventDefault();
        clearInput("desktop");
      }
      return;
    }
    if (event.key === "ArrowDown" && desktopOpen) {
      const firstAction = desktopPanelRef.current?.querySelector<HTMLElement>(
        "a[href], button[data-quick-retry]",
      );
      if (firstAction) {
        event.preventDefault();
        firstAction.focus();
      }
    }
  }

  function handleDesktopPanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dismissDesktopPanel(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const links = Array.from(
      desktopPanelRef.current?.querySelectorAll<HTMLElement>("a[href]") ?? [],
    );
    if (links.length === 0) return;
    const activeIndex = links.findIndex(
      (element) => element === document.activeElement,
    );
    if (activeIndex === -1) return;
    event.preventDefault();
    if (event.key === "ArrowDown") {
      const next = links[activeIndex + 1];
      if (next) next.focus();
    } else if (activeIndex === 0) {
      desktopInputRef.current?.focus();
    } else {
      links[activeIndex - 1]?.focus();
    }
  }

  const desktopHeaderSummary =
    state.kind === "loading"
      ? `正在搜索 ${project.name}…`
      : state.kind === "results"
        ? `在 ${project.name} 中找到 ${state.result.total} 条授权内容`
        : `搜索 ${project.name}`;

  return (
    <>
      {/* 桌面端（>= sm）：TopBar 原位直接输入，下方展开结果 Popover */}
      <div
        ref={containerRef}
        className="relative hidden sm:flex sm:mx-4 sm:w-auto sm:min-w-[12rem] sm:max-w-md sm:flex-1"
      >
        <form
          onSubmit={handleDesktopSubmit}
          role="search"
          aria-label={`在 ${project.name} 中快速搜索`}
          className="relative flex w-full items-center"
        >
          <Icon
            name="search"
            size={17}
            className="pointer-events-none absolute left-3 text-[var(--console-muted)]"
          />
          <input
            ref={desktopInputRef}
            type="text"
            inputMode="search"
            aria-label="项目快速搜索关键词"
            aria-expanded={desktopOpen}
            aria-controls={desktopOpen ? desktopPanelId : undefined}
            autoComplete="off"
            placeholder={triggerLabel}
            value={input}
            onChange={(event) => handleInputChange(event.target.value)}
            onFocus={() => {
              if (suppressFocusReopenRef.current) {
                suppressFocusReopenRef.current = false;
                return;
              }
              reopenDesktopPanelIfReady();
            }}
            onClick={() => reopenDesktopPanelIfReady()}
            onKeyDown={handleDesktopInputKeyDown}
            className={`h-9 w-full rounded-lg border border-[var(--console-line)] bg-[var(--console-surface)] pl-9 text-[13px] text-[var(--console-ink)] placeholder:text-[var(--console-muted)] focus:border-[var(--console-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--console-accent)] ${
              input ? "pr-20" : "pr-14"
            }`}
          />
          <div className="absolute inset-y-0 right-1 flex items-center gap-1">
            {input && (
              <button
                type="button"
                aria-label="清空项目搜索"
                onClick={() => clearInput("desktop")}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--console-muted)] hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]"
              >
                <Icon name="close" size={14} />
              </button>
            )}
            <button
              type="submit"
              disabled={!input.trim()}
              className="h-7 shrink-0 rounded-md bg-[var(--console-accent)] px-2.5 text-xs font-medium text-[var(--console-on-accent)] transition-colors hover:bg-[var(--console-accent-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)] disabled:bg-[var(--console-hover)] disabled:text-[var(--console-muted)]"
            >
              搜索
            </button>
          </div>
        </form>

        {desktopOpen && (
          <div
            ref={desktopPanelRef}
            id={desktopPanelId}
            role="region"
            aria-label={`搜索 ${project.name}`}
            onKeyDown={handleDesktopPanelKeyDown}
            className="fixed inset-x-3 top-[3.75rem] z-50 mx-auto max-w-2xl overflow-hidden rounded-xl border border-[var(--console-line)] bg-[var(--console-surface)] text-[var(--console-ink)] shadow-xl lg:inset-x-auto lg:mx-0 lg:absolute lg:left-1/2 lg:top-[calc(100%+0.5rem)] lg:w-[40rem] lg:-translate-x-1/2"
          >
            <div className="flex max-h-[calc(100dvh-5rem)] flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--console-line)] bg-[var(--console-sidebar)] px-4 py-2 text-xs text-[var(--console-muted)]">
                <span className="truncate">{desktopHeaderSummary}</span>
                <button
                  type="button"
                  aria-label="关闭项目搜索"
                  onClick={() => dismissDesktopPanel(true)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--console-muted)] hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]"
                >
                  <Icon name="close" size={15} />
                </button>
              </div>
              <QuickSearchResultsBody
                project={project}
                demo={demo}
                state={state}
                onRetry={() => {
                  desktopInputRef.current?.focus();
                  void runSearch();
                }}
                onClose={dismissDesktopPanel}
              />
            </div>
          </div>
        )}
      </div>

      {/* 窄屏（< sm）：TopBar 保留搜索图标按钮，点击后展开全宽搜索弹层 */}
      <button
        ref={mobileLauncherRef}
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={mobileOpen}
        onClick={(event) => {
          event.currentTarget.focus();
          setMobileOpen(true);
        }}
        className="console-button h-9 w-9 p-0 sm:hidden"
      >
        <Icon name="search" size={18} className="shrink-0" />
      </button>
      {mobileOpen && (
        <MobileQuickSearchDialog
          project={project}
          demo={demo}
          input={input}
          state={state}
          onInputChange={handleInputChange}
          onClear={() => clearInput("mobile")}
          onSearch={runSearch}
          onClose={() => {
            setMobileOpen(false);
            mobileLauncherRef.current?.focus();
          }}
        />
      )}
    </>
  );
}

function MobileQuickSearchDialog({
  project,
  demo,
  input,
  state,
  onInputChange,
  onClear,
  onSearch,
  onClose,
}: ProjectQuickSearchProps & {
  input: string;
  state: QuickSearchState;
  onInputChange: (next: string) => void;
  onClear: () => void;
  onSearch: () => Promise<void>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => {
      dialog?.close();
    };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSearch();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-x-0 bottom-auto top-3 m-0 mx-auto w-[calc(100%-1.5rem)] max-w-2xl overflow-hidden rounded-xl border border-[var(--console-line)] bg-[var(--console-surface)] p-0 text-[var(--console-ink)] shadow-2xl backdrop:bg-slate-900/30"
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <form
          onSubmit={submit}
          className="shrink-0 border-b border-[var(--console-line)] p-3"
        >
          <h2
            id={titleId}
            className="mb-2 truncate text-xs font-medium text-[var(--console-muted)]"
          >
            搜索 {project.name}
          </h2>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Icon
                name="search"
                size={18}
                className="pointer-events-none absolute left-3 top-3 text-[var(--console-muted)]"
              />
              <input
                ref={inputRef}
                type="text"
                inputMode="search"
                aria-label="项目快速搜索关键词"
                autoComplete="off"
                placeholder={triggerLabel}
                value={input}
                onChange={(event) => onInputChange(event.target.value)}
                className={`h-11 w-full rounded-lg border border-[var(--console-line)] bg-[var(--console-surface)] pl-10 text-base text-[var(--console-ink)] placeholder:text-[var(--console-muted)] focus:border-[var(--console-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--console-accent)] ${
                  input ? "pr-9" : "pr-2"
                }`}
              />
              {input && (
                <button
                  type="button"
                  aria-label="清空项目搜索"
                  onClick={() => {
                    onClear();
                    inputRef.current?.focus();
                  }}
                  className="absolute right-1.5 top-2 flex h-7 w-7 items-center justify-center rounded-md text-[var(--console-muted)] hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)]"
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!input.trim()}
              className="h-11 shrink-0 rounded-lg bg-[var(--console-accent)] px-3 text-sm font-medium text-[var(--console-on-accent)] hover:bg-[var(--console-accent-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)] focus-visible:ring-offset-2 disabled:bg-[var(--console-hover)] disabled:text-[var(--console-muted)]"
            >
              搜索
            </button>
            <button
              type="button"
              aria-label="关闭项目搜索"
              onClick={onClose}
              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--console-muted)] hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]"
            >
              <Icon name="close" size={19} />
            </button>
          </div>
        </form>

        <QuickSearchResultsBody
          project={project}
          demo={demo}
          state={state}
          onRetry={() => {
            inputRef.current?.focus();
            void onSearch();
          }}
          onClose={onClose}
        />
      </div>
    </dialog>
  );
}

function QuickSearchResultsBody({
  project,
  demo,
  state,
  onRetry,
  onClose,
}: {
  project: Project;
  demo: boolean;
  state: QuickSearchState;
  onRetry: () => void;
  onClose: () => void;
}) {
  function closeOnNavigation(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      onClose();
    }
  }

  if (state.kind === "loading") {
    return (
      <p
        role="status"
        className="px-4 py-5 text-sm text-[var(--console-muted)]"
      >
        正在搜索…
      </p>
    );
  }

  if (state.kind === "error") {
    const denied = [403, 404].includes(state.status ?? 0);
    const loginRequired = state.status === 401;
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-4 text-sm">
        <p role="alert" className="text-[var(--console-secondary)]">
          {denied
            ? "当前账号无法搜索此项目。"
            : loginRequired
              ? "请登录后再搜索。"
              : state.status === 503
                ? "检索服务不可用，请稍后重试。"
                : "搜索失败，请重试。"}
        </p>
        {!denied && !loginRequired && (
          <button
            type="button"
            data-quick-retry="true"
            className="shrink-0 rounded px-2 py-1 font-medium text-[var(--console-accent)] hover:bg-[var(--console-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]"
            onClick={onRetry}
          >
            重试检索
          </button>
        )}
      </div>
    );
  }

  if (state.kind !== "results") {
    return null;
  }

  const results = state.result.items.flatMap((hit) => {
    const href = projectSearchHitHref(project.id, hit, demo);
    return href ? [{ hit, href }] : [];
  });

  return (
    <>
      {results.length > 0 ? (
        <ul
          aria-label="搜索结果"
          className="min-h-0 divide-y divide-[var(--console-line)]/60 overflow-y-auto p-1.5"
        >
          {results.map(({ hit, href }) => {
            const kind = searchKindCopy[hit.kind];
            const status = hitStatusBadge(hit);
            const titleText = hit.highlights.title || hit.title;
            const bodyContext =
              hit.highlights.bodyText?.trim() || hit.bodySnippet?.trim() || "";
            return (
              <li key={hit.documentKey}>
                <a
                  href={href}
                  onClick={closeOnNavigation}
                  className="flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-[var(--console-hover)] focus-visible:bg-[var(--console-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--console-accent)]"
                >
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--console-sidebar)] text-[var(--console-secondary)]">
                    <Icon name={kind.icon} size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--console-ink)]">
                        <HighlightText text={titleText} />
                      </span>
                      {status && (
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${status.className}`}
                        >
                          {status.label}
                        </span>
                      )}
                    </span>
                    {bodyContext && (
                      <span
                        data-testid="quick-search-snippet"
                        className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--console-secondary)]"
                      >
                        <HighlightText text={bodyContext} />
                      </span>
                    )}
                    <span className="mt-1 block truncate text-[11px] text-[var(--console-muted)]">
                      {hitMetaSummary(hit)}
                    </span>
                  </span>
                  <Icon
                    name="arrow_forward"
                    size={17}
                    className="mt-1 shrink-0 text-[var(--console-muted)]"
                  />
                </a>
              </li>
            );
          })}
        </ul>
      ) : (
        <p
          role="status"
          className="px-4 py-5 text-sm text-[var(--console-muted)]"
        >
          {state.result.total === 0
            ? "未找到匹配的内容。"
            : "请在完整搜索页查看结果。"}
        </p>
      )}
      {state.result.total > 0 && (
        <a
          href={projectSearchHref(project.id, state.query, demo)}
          onClick={closeOnNavigation}
          className="shrink-0 border-t border-[var(--console-line)] px-4 py-3 text-sm font-medium text-[var(--console-accent)] hover:bg-[var(--console-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--console-accent)]"
        >
          查看全部 {state.result.total} 条结果
        </a>
      )}
    </>
  );
}
