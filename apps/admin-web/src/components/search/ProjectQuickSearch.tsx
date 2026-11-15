import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent } from "react";
import {
  projectSearchService,
  type ProjectSearchResult,
} from "../../services/searchService.ts";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { errorStatus } from "../common/listStates.ts";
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

export function ProjectQuickSearch({ project, demo }: ProjectQuickSearchProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(true);
        }}
        className="ml-2 mr-1 flex h-8 shrink-0 items-center justify-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2 text-xs text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:mx-4 sm:min-w-0 sm:max-w-md sm:flex-1 sm:justify-start sm:px-3"
      >
        <Icon name="search" size={18} className="shrink-0" />
        <span className="hidden truncate sm:block">{triggerLabel}</span>
      </button>
      {open && (
        <QuickSearchDialog
          project={project}
          demo={demo}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function QuickSearchDialog({
  project,
  demo,
  onClose,
}: ProjectQuickSearchProps & { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const titleId = useId();
  const [input, setInput] = useState("");
  const [state, setState] = useState<QuickSearchState>({ kind: "idle" });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => {
      pending.current?.abort();
      dialog?.close();
    };
  }, []);

  async function search() {
    const query = input.trim();
    if (!query) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setState({ kind: "loading" });
    try {
      const result = await projectSearchService(demo).search(
        project.id,
        { q: query, limit },
        request.signal,
      );
      if (!request.signal.aborted) setState({ kind: "results", query, result });
    } catch (error) {
      if (!request.signal.aborted) {
        setState({ kind: "error", status: errorStatus(error) });
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search();
  }

  function closeOnNavigation(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      onClose();
    }
  }

  const results =
    state.kind === "results"
      ? state.result.items.flatMap((hit) => {
          const href = projectSearchHitHref(project.id, hit, demo);
          return href ? [{ hit, href }] : [];
        })
      : [];
  const denied =
    state.kind === "error" && [403, 404].includes(state.status ?? 0);
  const loginRequired = state.kind === "error" && state.status === 401;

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
      className="fixed inset-x-0 bottom-auto top-14 m-0 mx-auto w-[calc(100%-1.5rem)] max-w-2xl overflow-hidden rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/30"
    >
      <div className="flex max-h-[calc(100dvh-4.25rem)] flex-col">
        <form
          onSubmit={submit}
          className="shrink-0 border-b border-slate-100 p-3 sm:p-4"
        >
          <h2
            id={titleId}
            className="mb-2 truncate text-xs font-medium text-slate-600"
          >
            搜索 {project.name}
          </h2>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Icon
                name="search"
                size={19}
                className="pointer-events-none absolute left-3 top-3 text-slate-500"
              />
              <input
                ref={inputRef}
                type="text"
                inputMode="search"
                aria-label="项目快速搜索关键词"
                autoComplete="off"
                placeholder={triggerLabel}
                value={input}
                onChange={(event) => {
                  const next = event.target.value;
                  setInput(next);
                  if (next.trim() !== input.trim()) {
                    pending.current?.abort();
                    setState({ kind: "idle" });
                  }
                }}
                className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-2 text-base placeholder:text-slate-500 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 sm:text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={!input.trim()}
              className="h-11 shrink-0 rounded-lg bg-brand-600 px-3 text-sm font-medium text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:bg-slate-100 disabled:text-slate-500"
            >
              搜索
            </button>
            <button
              type="button"
              aria-label="关闭项目搜索"
              onClick={onClose}
              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Icon name="close" size={19} />
            </button>
          </div>
        </form>

        {state.kind === "loading" && (
          <p role="status" className="px-4 py-5 text-sm text-slate-600">
            正在搜索…
          </p>
        )}
        {state.kind === "error" && (
          <div className="flex items-center justify-between gap-3 px-4 py-4 text-sm">
            <p role="alert" className="text-slate-700">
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
                className="shrink-0 rounded px-2 py-1 font-medium text-brand-700 hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                onClick={() => {
                  inputRef.current?.focus();
                  void search();
                }}
              >
                重试检索
              </button>
            )}
          </div>
        )}
        {state.kind === "results" && (
          <>
            {results.length > 0 ? (
              <ul aria-label="搜索结果" className="min-h-0 overflow-y-auto p-2">
                {results.map(({ hit, href }) => {
                  const kind = searchKindCopy[hit.kind];
                  return (
                    <li key={hit.documentKey}>
                      <a
                        href={href}
                        onClick={closeOnNavigation}
                        className="flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
                          <Icon name={kind.icon} size={17} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {hit.title}
                          </span>
                          <span className="mt-0.5 block text-xs text-slate-600">
                            {kind.label}
                            {hit.locale && ` · ${hit.locale}`}
                          </span>
                        </span>
                        <Icon
                          name="arrow_forward"
                          size={17}
                          className="shrink-0 text-slate-400"
                        />
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p role="status" className="px-4 py-5 text-sm text-slate-600">
                {state.result.total === 0
                  ? "未找到匹配的内容。"
                  : "请在完整搜索页查看结果。"}
              </p>
            )}
            {state.result.total > 0 && (
              <a
                href={projectSearchHref(project.id, state.query, demo)}
                onClick={closeOnNavigation}
                className="shrink-0 border-t border-slate-100 px-4 py-3 text-sm font-medium text-brand-700 hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
              >
                查看全部 {state.result.total} 条结果
              </a>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
