import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  CONSOLE_THEME_ORDER,
  ConsoleIcon,
  Input,
  useConsoleTheme,
} from "@docfabric/ui";
import { PROJECT_NAV_ITEMS } from "../../constants/navigation.ts";
import type { Project, SpaceItem } from "../../types.ts";
import type { ProjectSearchHit } from "../../services/searchService.ts";
import { searchHitDisplayKind } from "../search/searchNavigation.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  COMMAND_PALETTE_SEARCH_DEBOUNCE_MS,
  buildCommandQuickActions,
  commandPaletteOptionId,
  commandPaletteShortcutAction,
  commandPaletteShortcutLabels,
  moveCommandPaletteActiveIndex,
} from "./commandPaletteModel.ts";

export interface CommandPaletteProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  project: Project;
  projects: Project[];
  spaces: SpaceItem[];
  demo: boolean;
  knowledgeAssistantEnabled: boolean;
  canViewAuditLogs?: boolean;
  onSelectRoute: (routeId: string) => void;
  onSelectProject: (project: Project) => void;
  onSelectSpace: (spaceId: string) => void;
  onOpenDocument: (
    documentId: string,
    locale?: string,
    spaceId?: string,
  ) => void;
  onCreateFromTemplate: () => void;
  onToggleAnnotationInbox: () => void;
  onToggleTransferDrawer: () => void;
  onToggleKnowledgeAssistant: () => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}

interface PaletteItem {
  id: string;
  group: "quick" | "nav" | "space" | "document";
  label: string;
  description?: string;
  icon: string;
  testId?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface PaletteGroup {
  id: PaletteItem["group"];
  label: string;
  items: PaletteItem[];
}

interface DocumentSearchState {
  query: string;
  status: "idle" | "loading" | "ready" | "error";
  hits: ProjectSearchHit[];
  error?: string;
}

const DOCUMENT_GROUP_LIMIT = 8;

function hitMeta(hit: ProjectSearchHit): string {
  const parts: string[] = [];
  if (hit.documentKind === "file" || hit.documentKind === "board") {
    parts.push(searchHitDisplayKind(hit).label);
  }
  if (hit.spaceName) parts.push(hit.spaceName);
  if (hit.locale && hit.locale !== "und") parts.push(hit.locale);
  else if (hit.documentKind === "file" || hit.documentKind === "board") {
    parts.push("语言无关");
  }
  const stateLabel: Record<string, string> = {
    draft: "草稿",
    in_review: "审核中",
    approved: "已批准",
    archived: "已归档",
  };
  if (hit.editorialState) parts.push(stateLabel[hit.editorialState] ?? "");
  return parts.filter(Boolean).join(" · ");
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onOpen,
  onClose,
  project,
  projects,
  spaces,
  demo,
  knowledgeAssistantEnabled,
  canViewAuditLogs = false,
  onSelectRoute,
  onSelectProject,
  onSelectSpace,
  onOpenDocument,
  onCreateFromTemplate,
  onToggleAnnotationInbox,
  onToggleTransferDrawer,
  onToggleKnowledgeAssistant,
  triggerRef,
}) => {
  const searchService = useConsoleServices(demo).search;
  const { resolvedTheme, setPreference } = useConsoleTheme();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchRetry, setSearchRetry] = useState(0);
  const [docSearch, setDocSearch] = useState<DocumentSearchState>({
    query: "",
    status: "idle",
    hits: [],
  });
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const requestIdRef = useRef(0);

  const shortcutLabels = useMemo(() => {
    const platform = typeof navigator !== "undefined" ? navigator.platform : "";
    const labels = commandPaletteShortcutLabels(platform);
    return {
      primary: labels.primary === "⌘K" ? "⌘K / Ctrl+K" : "Ctrl+K / ⌘K",
      editor:
        labels.editor === "⌘⇧K" ? "⌘⇧K / Ctrl+Shift+K" : "Ctrl+Shift+K / ⌘⇧K",
    };
  }, []);

  const canCreateDocument =
    project.status === "active" &&
    (demo ||
      spaces.some(
        (space) =>
          space.lifecycle === "active" &&
          Boolean(space.role) &&
          space.role !== "viewer",
      ));

  const quickActions = useMemo(
    () =>
      buildCommandQuickActions({
        archived: project.status === "archived",
        canCreateDocument,
        knowledgeAssistantEnabled,
      }),
    [project.status, canCreateDocument, knowledgeAssistantEnabled],
  );

  const closePalette = useCallback(() => {
    onClose();
  }, [onClose]);

  const executeItem = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item || item.disabled) return;
      closePalette();
      item.onSelect();
    },
    [closePalette],
  );

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();

  const groups = useMemo<PaletteGroup[]>(() => {
    const matches = (label: string, description?: string) =>
      !normalizedQuery ||
      `${label} ${description ?? ""}`.toLowerCase().includes(normalizedQuery);
    const result: PaletteGroup[] = [];

    const quickItems: PaletteItem[] = quickActions
      .filter((action) => matches(action.label))
      .map((action) => ({
        id: `quick:${action.id}`,
        group: "quick",
        label: action.label,
        icon: action.icon,
        testId: `command-palette-action-${action.id}`,
        onSelect: () => {
          if (action.id === "create_from_template") onCreateFromTemplate();
          else if (action.id === "annotation_inbox") onToggleAnnotationInbox();
          else if (action.id === "transfer_jobs") onToggleTransferDrawer();
          else if (action.id === "knowledge_assistant")
            onToggleKnowledgeAssistant();
          else if (action.id === "theme_toggle") {
            const currentIndex = CONSOLE_THEME_ORDER.indexOf(resolvedTheme.id);
            const next =
              CONSOLE_THEME_ORDER[
                (currentIndex + 1) % CONSOLE_THEME_ORDER.length
              ];
            setPreference(next);
          }
        },
      }));
    const switchProjectItems: PaletteItem[] = projects
      .filter((item) => item.id !== project.id)
      .filter((item) => matches(`切换项目：${item.name}`, item.description))
      .map((item) => ({
        id: `quick:switch-project:${item.id}`,
        group: "quick",
        label: `切换项目：${item.name}`,
        description: item.team || item.description,
        icon: "compare_arrows",
        testId: `command-palette-switch-project-${item.id}`,
        onSelect: () => onSelectProject(item),
      }));
    if (quickItems.length > 0 || switchProjectItems.length > 0) {
      result.push({
        id: "quick",
        label: "快捷动作",
        items: [...quickItems, ...switchProjectItems],
      });
    }

    const navItems: PaletteItem[] = PROJECT_NAV_ITEMS.filter(
      (item) =>
        (canViewAuditLogs || item.id !== "audit-logs") &&
        matches(item.label, item.id),
    ).map((item) => ({
      id: `nav:${item.id}`,
      group: "nav",
      label: item.label,
      description: "页面导航",
      icon: item.icon,
      testId: `command-palette-nav-${item.id}`,
      onSelect: () => onSelectRoute(item.id),
    }));
    if (navItems.length > 0) {
      result.push({ id: "nav", label: "页面导航", items: navItems });
    }

    const spaceItems: PaletteItem[] = spaces
      .filter((space) => matches(space.name, space.description ?? ""))
      .map((space) => ({
        id: `space:${space.id}`,
        group: "space",
        label: space.name,
        description:
          space.lifecycle === "archived" ? "知识空间 · 已归档" : "知识空间",
        icon: "folder_shared",
        testId: `command-palette-space-${space.id}`,
        onSelect: () => onSelectSpace(space.id),
      }));
    if (spaceItems.length > 0) {
      result.push({ id: "space", label: "知识空间", items: spaceItems });
    }

    if (trimmedQuery) {
      const documentItems: PaletteItem[] = [];
      if (docSearch.status === "loading") {
        documentItems.push({
          id: "document:loading",
          group: "document",
          label: "正在检索文档…",
          description: trimmedQuery,
          icon: "search",
          disabled: true,
          onSelect: () => {},
        });
      } else if (docSearch.status === "error") {
        documentItems.push({
          id: "document:error",
          group: "document",
          label: docSearch.error || "文档检索失败，请稍后重试",
          description: "点击重新检索",
          icon: "error",
          testId: "command-palette-search-retry",
          onSelect: () => setSearchRetry((value) => value + 1),
        });
      } else if (docSearch.status === "ready") {
        if (docSearch.hits.length === 0) {
          documentItems.push({
            id: "document:empty",
            group: "document",
            label: "未找到匹配的文档",
            description: trimmedQuery,
            icon: "article",
            disabled: true,
            onSelect: () => {},
          });
        } else {
          for (const hit of docSearch.hits.slice(0, DOCUMENT_GROUP_LIMIT)) {
            if (hit.kind !== "document" || !hit.documentId) continue;
            const documentId = hit.documentId;
            const displayKind = searchHitDisplayKind(hit);
            documentItems.push({
              id: `document:${hit.indexId}`,
              group: "document",
              label: hit.title,
              description: hitMeta(hit),
              icon: displayKind.icon,
              testId: `command-palette-document-${documentId}`,
              onSelect: () =>
                onOpenDocument(
                  documentId,
                  hit.locale === "und" ? undefined : hit.locale,
                  hit.spaceId,
                ),
            });
          }
        }
      }
      if (documentItems.length > 0) {
        result.push({
          id: "document",
          label: "文档检索结果",
          items: documentItems,
        });
      }
    }
    return result;
  }, [
    quickActions,
    projects,
    project.id,
    spaces,
    canViewAuditLogs,
    normalizedQuery,
    trimmedQuery,
    docSearch,
    resolvedTheme.id,
    onCreateFromTemplate,
    onToggleAnnotationInbox,
    onToggleTransferDrawer,
    onToggleKnowledgeAssistant,
    onSelectProject,
    onSelectRoute,
    onSelectSpace,
    onOpenDocument,
    setPreference,
  ]);

  const items = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const itemIndexById = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, index) => map.set(item.id, index));
    return map;
  }, [items]);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;

  // Reset palette state each time it opens and restore focus to its opener on close.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setQuery("");
      setActiveIndex(0);
      setSearchRetry(0);
      setDocSearch({ query: "", status: "idle", hits: [] });
      const frame = requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const target =
        openerRef.current?.isConnected && openerRef.current !== document.body
          ? openerRef.current
          : (triggerRef?.current ?? null);
      openerRef.current = null;
      requestAnimationFrame(() => target?.focus({ preventScroll: true }));
    }
    return undefined;
  }, [open, triggerRef]);

  useEffect(() => {
    if (!open) return;
    const firstEnabled = items.findIndex((item) => !item.disabled);
    setActiveIndex((prev) => {
      if (prev >= 0 && prev < items.length && !items[prev]?.disabled) {
        return prev;
      }
      return firstEnabled;
    });
  }, [items, open]);

  // Debounced document search with AbortController and stale-response guard.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    const requestId = ++requestIdRef.current;
    if (!q) {
      setDocSearch({ query: "", status: "idle", hits: [] });
      return;
    }
    setDocSearch({ query: q, status: "loading", hits: [] });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchService
        .search(
          project.id,
          { q, kind: "document", limit: DOCUMENT_GROUP_LIMIT },
          controller.signal,
        )
        .then((result) => {
          if (controller.signal.aborted || requestId !== requestIdRef.current)
            return;
          setDocSearch({
            query: q,
            status: "ready",
            hits: result.items.filter((hit) => hit.kind === "document"),
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || requestId !== requestIdRef.current)
            return;
          setDocSearch({
            query: q,
            status: "error",
            hits: [],
            error:
              err instanceof Error ? err.message : "文档检索失败，请稍后重试",
          });
        });
    }, COMMAND_PALETTE_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, project.id, searchService, searchRetry]);

  // Lock document scroll while the command palette dialog is mounted open.
  useEffect(() => {
    if (!open || typeof document === "undefined") return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Global shortcut listener + palette-scoped keyboard navigation and focus trap.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (open) {
        if (event.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closePalette();
          return;
        }
        if (event.key === "Tab") {
          const root = dialogRef.current;
          if (root) {
            const focusable = Array.from(
              root.querySelectorAll<HTMLElement>(
                'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
              ),
            ).filter((el) => el.getClientRects().length > 0);
            if (focusable.length === 0) {
              event.preventDefault();
              return;
            }
            const first = focusable[0]!;
            const last = focusable[focusable.length - 1]!;
            const current = document.activeElement;
            if (event.shiftKey) {
              if (current === first || !root.contains(current)) {
                event.preventDefault();
                last.focus();
              }
            } else if (current === last || !root.contains(current)) {
              event.preventDefault();
              first.focus();
            }
          }
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex((prev) =>
            moveCommandPaletteActiveIndex(
              prev,
              event.key === "ArrowDown" ? 1 : -1,
              items.length,
            ),
          );
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          executeItem(activeIndex >= 0 ? items[activeIndex] : undefined);
        }
        return;
      }
      const action = commandPaletteShortcutAction({
        key: event.key,
        code: event.code,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        defaultPrevented: event.defaultPrevented,
        target: event.target,
      });
      if (action !== "open") return;
      event.preventDefault();
      const current = document.activeElement;
      openerRef.current =
        current instanceof HTMLElement && current !== document.body
          ? current
          : null;
      onOpen();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, items, activeIndex, executeItem, closePalette, onOpen]);

  if (!open) return null;

  return (
    <div
      className="console-palette fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-[10vh] sm:p-6"
      data-testid="command-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePalette();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        data-testid="command-palette-dialog"
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <ConsoleIcon
            name="search"
            size={16}
            className="shrink-0 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={
              activeItem ? commandPaletteOptionId(activeIndex) : undefined
            }
            aria-autocomplete="list"
            aria-label="搜索命令、页面、空间或文档"
            value={query}
            placeholder="搜索命令、页面、空间或文档…"
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            className="h-8 border-0 bg-transparent px-0 shadow-none focus-visible:border-transparent focus-visible:ring-0"
          />
          <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground sm:flex">
            <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono">
              {shortcutLabels.primary}
            </span>
          </span>
        </div>

        <div
          id="command-palette-listbox"
          role="listbox"
          aria-label="命令与检索结果"
          className="max-h-[min(60vh,520px)] overflow-y-auto p-2"
        >
          {groups.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              未找到匹配的命令、页面或知识空间；可继续输入以检索文档。
            </div>
          ) : (
            groups.map((group) => (
              <div
                key={group.id}
                role="group"
                aria-label={group.label}
                className="mb-2 last:mb-0"
              >
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const index = itemIndexById.get(item.id) ?? -1;
                    const active = index === activeIndex && !item.disabled;
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        role="option"
                        id={commandPaletteOptionId(index)}
                        aria-selected={active}
                        aria-disabled={item.disabled || undefined}
                        data-testid={item.testId}
                        disabled={item.disabled}
                        onMouseEnter={() => {
                          if (!item.disabled && index >= 0) {
                            setActiveIndex(index);
                          }
                        }}
                        onClick={() => executeItem(item)}
                        variant="ghost"
                        className={
                          active
                            ? "h-auto w-full justify-start gap-2 bg-accent px-2 py-2 text-left text-accent-foreground hover:bg-accent hover:text-accent-foreground"
                            : "h-auto w-full justify-start gap-2 px-2 py-2 text-left text-foreground"
                        }
                      >
                        <ConsoleIcon
                          name={item.icon}
                          size={15}
                          className="shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium">
                            {item.label}
                          </span>
                          {item.description && (
                            <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                              {item.description}
                            </span>
                          )}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span>编辑区聚焦时使用 {shortcutLabels.editor}</span>
        </div>
      </div>
    </div>
  );
};
