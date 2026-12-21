import React, { useEffect, useRef, useState } from "react";
import { Badge, Button, ConsoleIcon } from "@docfabric/ui";
import type {
  OperatorUser,
  Organization,
  Project,
  SpaceItem,
} from "../../types.ts";
import {
  type ParsedProjectRoute,
  type SpaceWorkspaceTab,
} from "../../utils/projectRoutes.ts";

import { type FaqService } from "../../services/faqService.ts";
import { type TeamService } from "../../services/teamService.ts";
import { type SnippetService } from "../../services/snippetService.ts";
import { type AssetService } from "../../services/assetService.ts";
import { type ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import { invalidateHttpCache } from "../../services/http.ts";
import {
  NAV_COUNTS_CHANGED_EVENT,
  type NavCountKey,
  type NavCountsChangedDetail,
} from "../../utils/navCounts.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { TopBar } from "../layout/TopBar.tsx";
import { ProjectSidebar } from "../layout/ProjectSidebar.tsx";
import { useLayoutPreferencesOptional } from "../layout/layoutPreferences.tsx";
import { WorkspaceSlot } from "./WorkspaceSlot.tsx";
import { NavigationDrawer } from "../layout/NavigationDrawer.tsx";
import { ProjectQuickSearch } from "../search/ProjectQuickSearch.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { ProjectKnowledgeDrawer } from "../ai/ProjectKnowledgeDrawer.tsx";
import { TransferJobsDrawer } from "../transfer/TransferJobsDrawer.tsx";
import { AnnotationInboxDrawer } from "../annotations/AnnotationInboxDrawer.tsx";
import {
  ANNOTATION_INBOX_POLL_INTERVAL_MS,
  formatUnreadMentionBadge,
} from "../annotations/annotationInboxModel.ts";
import {
  ANNOTATION_INBOX_CHANGED_EVENT,
  type AnnotationInboxChangedDetail,
  type AnnotationService,
} from "../../services/annotationService.ts";
import {
  isTransferJobActive,
  OPEN_TRANSFER_DRAWER_EVENT,
  TRANSFER_JOBS_CHANGED_EVENT,
  type OpenTransferDrawerDetail,
  type TransferJobsChangedDetail,
  type TransferService,
} from "../../services/transferService.ts";
import {
  type AiService,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

interface ProjectAppShellProps {
  demo: boolean;
  currentOrg: Organization;
  currentProject: Project;
  projects: Project[];
  user: OperatorUser;
  /** Organization administrator: may manage Project-scoped notification subscriptions. */
  organizationAdministrator?: boolean;
  activeRoute: string;
  parsedRoute?: ParsedProjectRoute;
  initialSwitcherOpen?: boolean;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  initialSpaceTab?: SpaceWorkspaceTab;
  onSyncRouteFromHash?: () => void;
  onSelectRoute: (routeId: string) => void;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
  onOpenDocumentFromPalette?: (
    documentId: string,
    locale?: string,
    spaceId?: string,
  ) => void;
  onSelectSpaceFromPalette?: (spaceId: string) => void;
  onCreateFromTemplateFromPalette?: () => void;
}

/** 列表全量分页（limit=100 + cursor），带页数上限防异常游标死循环。 */
async function countAllPages<T>(
  fetchPage: (
    cursor: string | null,
  ) => Promise<{ items: T[]; nextCursor: string | null }>,
  maxPages = 100,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;
  let pages = 0;
  do {
    if (pages >= maxPages) break;
    pages += 1;
    const page = await fetchPage(cursor);
    total += page.items.length;
    if (page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

async function countAllFaqs(
  service: FaqService,
  projectId: string,
): Promise<number> {
  return countAllPages((cursor) =>
    service.listFaqs(projectId, {
      limit: 100,
      cursor: cursor ?? undefined,
    }),
  );
}

async function countAllMembers(
  service: TeamService,
  projectId: string,
): Promise<number> {
  return countAllPages((cursor) =>
    service.listProjectMembers(projectId, {
      limit: 100,
      cursor: cursor ?? undefined,
    }),
  );
}

async function countAllSnippets(
  service: SnippetService,
  projectId: string,
): Promise<number> {
  return countAllPages((cursor) =>
    service.listSnippets(projectId, {
      limit: 100,
      cursor: cursor ?? undefined,
    }),
  );
}

async function countAllApiDefinitions(
  service: ApiDefinitionService,
  projectId: string,
): Promise<number> {
  return countAllPages((cursor) =>
    service.listApiDefinitions(projectId, {
      lifecycle: "all",
      limit: 100,
      cursor: cursor ?? undefined,
    }),
  );
}

/**
 * 素材库总数不翻页：每个 Asset 只有一个主文件夹（或未分组），
 * `listAssetFolders` 一次返回同权限范围的各文件夹计数与未分组计数。
 */
async function countAssets(
  service: AssetService,
  projectId: string,
): Promise<number> {
  const folders = await service.listAssetFolders(projectId);
  return (
    folders.items.reduce((sum, folder) => sum + folder.assetCount, 0) +
    folders.ungroupedAssetCount
  );
}

const ALL_NAV_COUNT_KEYS: readonly NavCountKey[] = [
  "documents",
  "faq",
  "members",
  "spaces",
  "sites",
  "snippets",
  "assets",
  "api",
];

interface NavCountLoad {
  key: NavCountKey;
  value: number;
  /** 空间读取同时带回名称表，供“知识空间”路由标题使用。 */
  spaces?: SpaceItem[];
}

interface HttpNavCountResult {
  values: Record<NavCountKey, number>;
  spaces?: SpaceItem[];
}

export const ProjectAppShell: React.FC<ProjectAppShellProps> = ({
  demo,
  currentOrg,
  currentProject,
  projects,
  user,
  organizationAdministrator = false,
  activeRoute,
  parsedRoute,
  initialSwitcherOpen = false,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "workspace",
  registerSpaceSettingsLeave,
  onSyncRouteFromHash,
  onSelectRoute,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
  onOpenDocumentFromPalette,
  onSelectSpaceFromPalette,
  onCreateFromTemplateFromPalette,
}) => {
  // 侧栏计数只来自真实读取：演示模式读 fixture 数据，真实模式用一次
  // `GET /projects/{id}/counts` 聚合替代 8 路全量翻页；失败或无权时省略
  // 徽标，不回退到 fixtures 的常量。
  const [navCounts, setNavCounts] = useState<Record<string, number>>({});
  const [spacesList, setSpacesList] = useState<SpaceItem[]>([]);
  // 空间创建成功后由 SpaceListView 广播全量刷新；内容资产的创建/归档
  // 由 NAV_COUNTS_CHANGED_EVENT 带上受影响的键做局部刷新。
  const [countsVersion, setCountsVersion] = useState(0);
  const projectId = currentProject.id;
  const sitesLength = currentProject.sites?.length ?? 0;

  const consoleServices = useConsoleServices(demo);
  // 演示模式仍逐项读 fixture 服务（不伪造 HTTP 计数）；真实模式只保留
  // 聚合计数 + 轻量空间名表两个读取面。
  const fixtureServices = React.useMemo(() => {
    if (!projectId || !demo) return null;
    return {
      documents: consoleServices.document,
      faqs: consoleServices.faq,
      teams: consoleServices.team,
      spaces: consoleServices.space,
      snippets: consoleServices.snippet,
      assets: consoleServices.asset,
      apiDefinitions: consoleServices.apiDefinition,
    };
  }, [demo, projectId, consoleServices]);

  const httpServices = React.useMemo(() => {
    if (!projectId || demo) return null;
    return {
      project: consoleServices.project,
      spaces: consoleServices.space,
    };
  }, [demo, projectId, consoleServices]);

  // 项目/演示模式切换：旧徽标立即清空，等新读取填充，避免跨项目串数。
  useEffect(() => {
    setNavCounts({});
    setSpacesList([]);
  }, [fixtureServices, httpServices]);

  const loadFixtureNavCount = React.useCallback(
    async (key: NavCountKey): Promise<NavCountLoad> => {
      if (!fixtureServices) throw new Error("项目导航计数不可用");
      switch (key) {
        case "documents":
          return {
            key,
            value: await fixtureServices.documents
              .listDocuments(projectId)
              .then((result) => result.summary.total),
          };
        case "faq":
          return {
            key,
            value: await countAllFaqs(fixtureServices.faqs, projectId),
          };
        case "members":
          return {
            key,
            value: await countAllMembers(fixtureServices.teams, projectId),
          };
        case "spaces": {
          // 侧栏只需空间总数与名称列表，跳过全项目文档统计与全空间目录树拉取。
          const result = await fixtureServices.spaces.listSpaces(
            projectId,
            undefined,
            { includeCounts: false },
          );
          return {
            key,
            value: result.summary.totalSpaces,
            spaces: result.spaces,
          };
        }
        case "sites":
          return { key, value: sitesLength };
        case "snippets":
          return {
            key,
            value: await countAllSnippets(fixtureServices.snippets, projectId),
          };
        case "assets":
          return {
            key,
            value: await countAssets(fixtureServices.assets, projectId),
          };
        case "api":
          return {
            key,
            value: await countAllApiDefinitions(
              fixtureServices.apiDefinitions,
              projectId,
            ),
          };
      }
    },
    [fixtureServices, projectId, sitesLength],
  );

  /** 真实模式：一次聚合计数 + 一次轻量空间名表（含 ABORT 全链路）。 */
  const loadHttpNavCounts = React.useCallback(
    async (
      signal: AbortSignal,
      includeSpaces: boolean,
    ): Promise<HttpNavCountResult> => {
      if (!httpServices) throw new Error("项目导航计数不可用");
      const counts = await httpServices.project.getProjectCounts(
        projectId,
        signal,
      );
      const values: Record<NavCountKey, number> = {
        documents: counts.documents,
        faq: counts.faqs,
        members: counts.members,
        spaces: counts.spaces,
        sites: counts.sites,
        snippets: counts.snippets,
        assets: counts.assets,
        api: counts.apiDefinitions,
      };
      let spaces: SpaceItem[] | undefined;
      if (includeSpaces) {
        // 轻量空间名表：includeCounts=false，一次读取名称与生命周期。
        const result = await httpServices.spaces.listSpaces(
          projectId,
          undefined,
          { includeCounts: false },
          signal,
        );
        spaces = result.spaces;
      }
      return { values, spaces };
    },
    [httpServices, projectId],
  );

  // 首次进入项目、切项目与 spaces-changed 后刷新徽标。
  useEffect(() => {
    if (!fixtureServices && !httpServices) return;
    let alive = true;
    const controller = new AbortController();
    void (async () => {
      if (fixtureServices) {
        const settled = await Promise.allSettled(
          ALL_NAV_COUNT_KEYS.map(loadFixtureNavCount),
        );
        if (!alive) return;
        const next: Record<string, number> = {};
        let nextSpaces: SpaceItem[] | undefined;
        for (const result of settled) {
          if (result.status !== "fulfilled") continue;
          next[result.value.key] = result.value.value;
          if (result.value.spaces) nextSpaces = result.value.spaces;
        }
        setNavCounts((previous) => ({ ...previous, ...next }));
        if (nextSpaces) setSpacesList(nextSpaces);
        return;
      }
      const result = await loadHttpNavCounts(controller.signal, true);
      if (!alive) return;
      setNavCounts(result.values);
      if (result.spaces) setSpacesList(result.spaces);
    })().catch(() => {
      if (!alive) return;
      // 失败/无权时省略徽标，不显示错误的 0 或跨项目旧值。
      setNavCounts({});
      setSpacesList([]);
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [
    fixtureServices,
    httpServices,
    countsVersion,
    loadFixtureNavCount,
    loadHttpNavCounts,
  ]);

  // 内容资产在各自管理页内创建/归档后广播受影响的键：真实模式按精确
  // 资源键失效聚合缓存后重读一次 counts；空间键同时刷新名称表。
  useEffect(() => {
    if (!fixtureServices && !httpServices) return;
    let alive = true;
    const controllers = new Set<AbortController>();
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<NavCountsChangedDetail>).detail;
      const keys = detail?.keys?.length ? detail.keys : [...ALL_NAV_COUNT_KEYS];
      if (fixtureServices) {
        void Promise.allSettled(keys.map(loadFixtureNavCount)).then(
          (settled) => {
            if (!alive) return;
            const updates: Record<string, number> = {};
            let nextSpaces: SpaceItem[] | undefined;
            for (const result of settled) {
              if (result.status !== "fulfilled") continue;
              updates[result.value.key] = result.value.value;
              if (result.value.spaces) nextSpaces = result.value.spaces;
            }
            if (Object.keys(updates).length > 0) {
              setNavCounts((previous) => ({ ...previous, ...updates }));
            }
            if (nextSpaces) setSpacesList(nextSpaces);
          },
        );
        return;
      }
      if (!httpServices) return;
      const includeSpaces = keys.includes("spaces");
      invalidateHttpCache({ projectId }, "/counts");
      if (includeSpaces) {
        invalidateHttpCache(
          { projectId },
          `/projects/${encodeURIComponent(projectId)}/spaces`,
        );
      }
      const controller = new AbortController();
      controllers.add(controller);
      void loadHttpNavCounts(controller.signal, includeSpaces)
        .then((result) => {
          if (!alive) return;
          setNavCounts((previous) => ({ ...previous, ...result.values }));
          if (result.spaces) setSpacesList(result.spaces);
        })
        .catch(() => {
          // A failed targeted refresh keeps the previous badge quiet.
        })
        .finally(() => controllers.delete(controller));
    };
    window.addEventListener(NAV_COUNTS_CHANGED_EVENT, handler);
    return () => {
      alive = false;
      for (const controller of controllers) controller.abort();
      window.removeEventListener(NAV_COUNTS_CHANGED_EVENT, handler);
    };
  }, [
    fixtureServices,
    httpServices,
    loadFixtureNavCount,
    loadHttpNavCounts,
    projectId,
  ]);

  useEffect(() => {
    const refresh = () => setCountsVersion((value) => value + 1);
    window.addEventListener("docfabric:spaces-changed", refresh);
    return () =>
      window.removeEventListener("docfabric:spaces-changed", refresh);
  }, []);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const commandPaletteTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setCommandPaletteOpen(false);
  }, [projectId, demo]);
  // <1024 导航抽屉（状态矩阵"≤768单栏/导航抽屉"）；≥1024 侧边栏常驻。导航内容不变。
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const drawerClose = () => setNavDrawerOpen(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const knowledgeTriggerRef = useRef<HTMLButtonElement>(null);
  const [transferDrawerOpen, setTransferDrawerOpen] = useState(false);
  const [transferHighlightJobId, setTransferHighlightJobId] = useState<
    string | null
  >(null);
  const [activeTransferCount, setActiveTransferCount] = useState(0);
  const transferTriggerRef = useRef<HTMLButtonElement>(null);
  const transferService: TransferService = consoleServices.transfer;
  const [annotationInboxOpen, setAnnotationInboxOpen] = useState(false);
  const [unreadMentionCount, setUnreadMentionCount] = useState(0);
  const annotationInboxTriggerRef = useRef<HTMLButtonElement>(null);
  const annotationInboxGenRef = useRef(0);
  const annotationService: AnnotationService = consoleServices.annotation;
  const refreshUnreadMentionCount = React.useCallback(
    async (options?: { signal?: AbortSignal; throwOnError?: boolean }) => {
      if (!projectId) {
        setUnreadMentionCount(0);
        return;
      }
      const gen = ++annotationInboxGenRef.current;
      try {
        const res = await annotationService.listProjectInbox(projectId, {
          scope: "mentioned",
          limit: 1,
          signal: options?.signal,
        });
        if (options?.signal?.aborted) return;
        if (gen === annotationInboxGenRef.current) {
          setUnreadMentionCount(res.unreadMentionCount);
        }
      } catch (err) {
        // Keep the previous badge quiet when a background refresh fails, but
        // the adaptive poll still needs terminal 401/403/404 errors to stop.
        if (options?.throwOnError && !options?.signal?.aborted) throw err;
      }
    },
    [projectId, annotationService],
  );
  useEffect(() => {
    setAnnotationInboxOpen(false);
    setUnreadMentionCount(0);
  }, [projectId, demo]);
  useEffect(() => {
    // Route changes only need a badge refresh while the document is visible;
    // hidden tabs refresh on the next visibility transition instead.
    if (typeof document !== "undefined" && document.hidden) return;
    void refreshUnreadMentionCount();
  }, [
    refreshUnreadMentionCount,
    activeRoute,
    parsedRoute?.spaceId,
    parsedRoute?.documentId,
    parsedRoute?.queryString,
  ]);
  useEffect(() => {
    if (!projectId) return;
    let scheduled = 0;
    const scheduleRefresh = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      // focus and visibilitychange fire together when returning to the tab;
      // coalesce them into one unread-count read.
      window.clearTimeout(scheduled);
      scheduled = window.setTimeout(() => {
        scheduled = 0;
        void refreshUnreadMentionCount();
      }, 250);
    };
    const onFocus = () => scheduleRefresh();
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") scheduleRefresh();
    };
    const onInboxChanged = (event: Event) => {
      const detail = (event as CustomEvent<AnnotationInboxChangedDetail>)
        .detail;
      if (detail?.projectId && detail.projectId !== projectId) return;
      if (typeof detail?.unreadMentionCount === "number") {
        annotationInboxGenRef.current += 1;
        setUnreadMentionCount(detail.unreadMentionCount);
      } else {
        void refreshUnreadMentionCount();
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener(ANNOTATION_INBOX_CHANGED_EVENT, onInboxChanged);
    const controller = new AbortController();
    const stopPolling = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: ANNOTATION_INBOX_POLL_INTERVAL_MS,
      maxDelayMs: ANNOTATION_INBOX_POLL_INTERVAL_MS,
      immediate: false,
      poll: async () => {
        await refreshUnreadMentionCount({
          signal: controller.signal,
          throwOnError: true,
        });
        return true;
      },
      onError: () => {
        // Badge state stays quiet; adaptive polling stops on auth failures.
      },
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(
        ANNOTATION_INBOX_CHANGED_EVENT,
        onInboxChanged,
      );
      window.clearTimeout(scheduled);
      controller.abort();
      stopPolling();
    };
  }, [projectId, refreshUnreadMentionCount]);
  const refreshActiveTransferCount = React.useCallback(
    async (options?: { signal?: AbortSignal; throwOnError?: boolean }) => {
      if (!projectId) {
        setActiveTransferCount(0);
        return;
      }
      try {
        // P8-T017: completeness over a fixed 50-row window; the drawer order is
        // newest first so the count is exact without truncating older active jobs.
        let cursor: string | undefined;
        let count = 0;
        do {
          options?.signal?.throwIfAborted();
          const list = await transferService.listProjectTransferJobs(
            projectId,
            { limit: 100, cursor },
            options?.signal,
          );
          count += list.items.filter((j) =>
            isTransferJobActive(j.status),
          ).length;
          if (!list.nextCursor || list.nextCursor === cursor) break;
          cursor = list.nextCursor;
        } while (cursor);
        if (!options?.signal?.aborted) setActiveTransferCount(count);
      } catch (err) {
        // Keep the previous badge quiet, but the adaptive poll needs terminal
        // auth failures to break the loop.
        if (options?.throwOnError && !options?.signal?.aborted) throw err;
      }
    },
    [projectId, transferService],
  );
  useEffect(() => {
    setTransferDrawerOpen(false);
    setTransferHighlightJobId(null);
    setActiveTransferCount(0);
    void refreshActiveTransferCount();
  }, [refreshActiveTransferCount]);
  useEffect(() => {
    if (!projectId) return;
    const onOpenDrawer = (event: Event) => {
      const detail = (event as CustomEvent<OpenTransferDrawerDetail>).detail;
      if (detail?.projectId && detail.projectId !== projectId) return;
      setKnowledgeOpen(false);
      setAnnotationInboxOpen(false);
      setTransferHighlightJobId(detail?.jobId ?? null);
      setTransferDrawerOpen(true);
    };
    const onJobsChanged = (event: Event) => {
      const detail = (event as CustomEvent<TransferJobsChangedDetail>).detail;
      if (detail?.projectId && detail.projectId !== projectId) return;
      void refreshActiveTransferCount();
    };
    window.addEventListener(OPEN_TRANSFER_DRAWER_EVENT, onOpenDrawer);
    window.addEventListener(TRANSFER_JOBS_CHANGED_EVENT, onJobsChanged);
    return () => {
      window.removeEventListener(OPEN_TRANSFER_DRAWER_EVENT, onOpenDrawer);
      window.removeEventListener(TRANSFER_JOBS_CHANGED_EVENT, onJobsChanged);
    };
  }, [projectId, refreshActiveTransferCount]);
  useEffect(() => {
    if (!projectId || activeTransferCount === 0 || transferDrawerOpen) return;
    let scheduled = 0;
    const controller = new AbortController();
    const refreshWhenVisible = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      // focus + visibilitychange coalesce into one count read.
      window.clearTimeout(scheduled);
      scheduled = window.setTimeout(() => {
        scheduled = 0;
        void refreshActiveTransferCount({ signal: controller.signal }).catch(
          () => {},
        );
      }, 250);
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const stopPolling = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 4000,
      maxDelayMs: 4000,
      immediate: false,
      poll: async () => {
        await refreshActiveTransferCount({
          signal: controller.signal,
          throwOnError: true,
        });
        return true;
      },
      onError: () => {
        // Keep the previous badge; adaptive polling stops on terminal errors.
      },
    });
    return () => {
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.clearTimeout(scheduled);
      controller.abort();
      stopPolling();
    };
  }, [
    projectId,
    activeTransferCount,
    transferDrawerOpen,
    refreshActiveTransferCount,
  ]);
  const [projectAiSettings, setProjectAiSettings] =
    useState<ProjectAiSettings | null>(null);
  const projectAiService: AiService = consoleServices.ai;
  useEffect(() => {
    setKnowledgeOpen(false);
    if (!projectId) {
      setProjectAiSettings(null);
      return;
    }
    let alive = true;
    projectAiService
      .getProjectAiSettings(projectId)
      .then((res) => {
        if (alive) setProjectAiSettings(res.value);
      })
      .catch(() => {
        if (alive) setProjectAiSettings(null);
      });
    return () => {
      alive = false;
    };
  }, [projectAiService, projectId]);
  const knowledgeAssistantEnabled = Boolean(
    projectAiSettings?.organizationAiEnabled &&
    projectAiSettings?.knowledgeAssistantEnabled,
  );
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  useEffect(() => {
    if (activeRoute !== "search") setSearchFocusRequest(0);
  }, [activeRoute]);
  const openRoute = (routeId: string) => {
    if (routeId === "search") {
      setSearchFocusRequest((request) => request + 1);
      if (activeRoute !== "search") onSelectRoute(routeId);
    } else {
      onSelectRoute(routeId);
    }
    drawerClose();
  };
  const activeSpaceId = parsedRoute?.spaceId ?? initialSpaceId ?? null;
  const activeSpaceName =
    activeSpaceId && spacesList.find((s) => s.id === activeSpaceId)?.name;
  const activeSpaceTab = parsedRoute?.spaceTab ?? initialSpaceTab;
  const inSpaceWorkspace =
    activeRoute === "spaces" &&
    Boolean(activeSpaceId) &&
    activeSpaceTab === "workspace";
  const layoutPrefs = useLayoutPreferencesOptional();
  const setInSpaceWorkspace = layoutPrefs?.setInSpaceWorkspace;
  const zenMode = layoutPrefs?.zenMode ?? false;
  const setZenMode = layoutPrefs?.setZenMode;

  useEffect(() => {
    setInSpaceWorkspace?.(inSpaceWorkspace);
  }, [inSpaceWorkspace, setInSpaceWorkspace]);

  useEffect(() => {
    setZenMode?.(false);
  }, [activeRoute, activeSpaceId, activeSpaceTab, projectId, setZenMode]);

  useEffect(() => {
    if (zenMode) {
      setNavDrawerOpen(false);
    }
  }, [zenMode]);

  useEffect(() => {
    return () => {
      setInSpaceWorkspace?.(false);
      setZenMode?.(false);
    };
  }, [setInSpaceWorkspace, setZenMode]);

  const desktopSidebarCollapsed =
    layoutPrefs?.effectiveSidebarCollapsed ?? false;

  return (
    <div
      data-zen-mode={zenMode ? "true" : undefined}
      className="console-shell flex h-full flex-col overflow-hidden bg-background text-foreground"
    >
      {/* 1. Global Top Bar */}
      {!zenMode && (
        <TopBar
          user={user}
          currentOrg={currentOrg}
          currentProject={currentProject}
          activeScope="project"
          search={
            projectId && (
              <ProjectQuickSearch
                key={`${projectId}/${demo}`}
                project={currentProject}
                demo={demo}
              />
            )
          }
          commandPaletteTrigger={
            projectId ? (
              <Button
                ref={commandPaletteTriggerRef}
                type="button"
                variant="outline"
                size="sm"
                data-testid="topbar-command-palette-btn"
                title="打开命令面板（⌘K / Ctrl+K；编辑区聚焦时 ⌘⇧K / Ctrl+Shift+K）"
                onClick={() => setCommandPaletteOpen(true)}
                className="gap-1.5"
              >
                <ConsoleIcon name="search" size={14} />
                <span className="sr-only">打开</span>
                <span className="hidden lg:inline">命令面板</span>
                <span className="hidden font-mono text-[10px] leading-4 text-muted-foreground xl:inline">
                  ⌘K / Ctrl+K
                </span>
              </Button>
            ) : undefined
          }
          actions={
            projectId || knowledgeAssistantEnabled ? (
              <div className="flex items-center gap-1.5">
                {projectId && (
                  <Button
                    ref={annotationInboxTriggerRef}
                    type="button"
                    variant={annotationInboxOpen ? "secondary" : "outline"}
                    size="sm"
                    data-testid="topbar-annotation-inbox-btn"
                    aria-label={
                      unreadMentionCount > 0
                        ? `批注收件箱 ${formatUnreadMentionBadge(unreadMentionCount)} 条未读提及`
                        : "批注收件箱"
                    }
                    title="批注收件箱"
                    aria-haspopup="dialog"
                    aria-controls="project-annotation-inbox-drawer"
                    aria-expanded={annotationInboxOpen}
                    onClick={() => {
                      setKnowledgeOpen(false);
                      setTransferDrawerOpen(false);
                      setAnnotationInboxOpen((prev) => !prev);
                    }}
                    className="gap-1.5"
                  >
                    <ConsoleIcon name="inbox" size={15} />
                    <span className="hidden md:inline">批注收件箱</span>
                    {unreadMentionCount > 0 && (
                      <Badge
                        variant="warning"
                        data-testid="topbar-annotation-inbox-badge"
                        className="px-1.5 py-0 font-mono text-[10px] leading-4"
                      >
                        {formatUnreadMentionBadge(unreadMentionCount)}
                      </Badge>
                    )}
                  </Button>
                )}
                {projectId && (
                  <Button
                    ref={transferTriggerRef}
                    type="button"
                    variant={transferDrawerOpen ? "secondary" : "outline"}
                    size="sm"
                    data-testid="topbar-transfer-jobs-btn"
                    aria-label={
                      activeTransferCount > 0
                        ? `导入导出任务 ${activeTransferCount} 个进行中`
                        : "导入导出任务"
                    }
                    aria-haspopup="dialog"
                    aria-controls="project-transfer-jobs-drawer"
                    aria-expanded={transferDrawerOpen}
                    onClick={() => {
                      setKnowledgeOpen(false);
                      setAnnotationInboxOpen(false);
                      setTransferDrawerOpen((prev) => !prev);
                    }}
                    className="gap-1.5"
                  >
                    <ConsoleIcon name="download" size={15} />
                    <span className="hidden sm:inline">导出任务</span>
                    {activeTransferCount > 0 && (
                      <Badge
                        variant="default"
                        data-testid="topbar-transfer-active-badge"
                        className="px-1.5 py-0 font-mono text-[10px] leading-4"
                      >
                        {activeTransferCount}
                      </Badge>
                    )}
                  </Button>
                )}
                {knowledgeAssistantEnabled && (
                  <Button
                    ref={knowledgeTriggerRef}
                    type="button"
                    variant={knowledgeOpen ? "secondary" : "outline"}
                    size="sm"
                    data-testid="topbar-knowledge-assistant-btn"
                    // The visible label collapses below sm, so the icon-only state
                    // still needs an accessible name (axe button-name).
                    aria-label="知识助手"
                    aria-haspopup="dialog"
                    aria-controls="project-knowledge-drawer"
                    aria-expanded={knowledgeOpen}
                    onClick={() => {
                      setTransferDrawerOpen(false);
                      setAnnotationInboxOpen(false);
                      setKnowledgeOpen((prev) => !prev);
                    }}
                    className="gap-1.5"
                  >
                    <ConsoleIcon name="snippet" size={15} />
                    <span className="hidden sm:inline">知识助手</span>
                  </Button>
                )}
              </div>
            ) : undefined
          }
          onOpenNavDrawer={() => setNavDrawerOpen(true)}
          pageTitle={
            activeRoute === "overview"
              ? "总览"
              : activeRoute === "sites"
                ? "发布站点"
                : activeRoute === "documents"
                  ? parsedRoute?.deepLinkDocumentId
                    ? "文档工作区"
                    : "知识空间"
                  : activeRoute === "templates"
                    ? parsedRoute?.templateId
                      ? "模板编辑"
                      : "模板库"
                    : activeRoute === "faq"
                      ? "FAQ"
                      : activeRoute === "api"
                        ? "API 定义"
                        : activeRoute === "spaces"
                          ? activeSpaceName || "知识空间"
                          : activeRoute === "assets"
                            ? "素材库"
                            : activeRoute === "snippets"
                              ? "复用内容"
                              : activeRoute === "members"
                                ? "成员与权限"
                                : activeRoute === "notifications"
                                  ? "通知"
                                  : activeRoute === "audit-logs"
                                    ? "审计日志"
                                    : activeRoute === "search"
                                      ? "搜索"
                                      : activeRoute === "analytics"
                                        ? "访问分析"
                                        : activeRoute === "settings"
                                          ? "项目设置"
                                          : activeRoute
          }
          onNavigateToHub={onNavigateToHub}
        />
      )}

      {/* 2. Main Workspace: Project Sidebar + Content Slot */}
      <div className="flex flex-1 overflow-hidden">
        {!zenMode && (
          <ProjectSidebar
            counts={navCounts}
            currentProject={currentProject}
            projects={projects}
            currentOrg={currentOrg}
            user={user}
            organizationAdministrator={organizationAdministrator}
            activeRoute={activeRoute}
            initialSwitcherOpen={initialSwitcherOpen}
            collapsed={desktopSidebarCollapsed}
            onToggleCollapse={layoutPrefs?.toggleSidebar}
            onSelectRoute={openRoute}
            onSelectProject={onSelectProject}
            onNavigateToHub={onNavigateToHub}
            onOpenCreateProject={onOpenCreateProject}
            className="hidden lg:flex"
          />
        )}

        {!zenMode && (
          <NavigationDrawer
            label="项目导航"
            open={navDrawerOpen}
            onClose={drawerClose}
          >
            <ProjectSidebar
              counts={navCounts}
              currentProject={currentProject}
              projects={projects}
              currentOrg={currentOrg}
              user={user}
              organizationAdministrator={organizationAdministrator}
              activeRoute={activeRoute}
              collapsed={false}
              onSelectRoute={openRoute}
              onSelectProject={(project) => {
                onSelectProject(project);
                drawerClose();
              }}
              onNavigateToHub={() => {
                onNavigateToHub();
                drawerClose();
              }}
              onOpenCreateProject={onOpenCreateProject}
              className="flex"
            />
          </NavigationDrawer>
        )}

        <WorkspaceSlot
          currentProject={currentProject}
          organizationName={currentOrg.name}
          demo={demo}
          organizationAdministrator={organizationAdministrator}
          activeRoute={activeRoute}
          parsedRoute={parsedRoute}
          searchFocusRequest={searchFocusRequest}
          initialCreateOpen={initialCreateOpen}
          initialSpaceId={activeSpaceId}
          initialSpaceTab={parsedRoute?.spaceTab ?? initialSpaceTab}
          writableSpaces={spacesList}
          projectAiSettings={projectAiSettings}
          registerSpaceSettingsLeave={registerSpaceSettingsLeave}
          onSyncRouteFromHash={onSyncRouteFromHash}
        />
      </div>

      {knowledgeAssistantEnabled && projectId && (
        <ProjectKnowledgeDrawer
          open={knowledgeOpen}
          projectId={projectId}
          projectName={currentProject.name}
          defaultLocale={currentProject.defaultLocale || "zh-CN"}
          demo={demo}
          aiService={projectAiService}
          triggerRef={knowledgeTriggerRef}
          onClose={() => setKnowledgeOpen(false)}
        />
      )}

      {projectId && (
        <TransferJobsDrawer
          open={transferDrawerOpen}
          projectId={projectId}
          projectName={currentProject.name}
          demo={demo}
          transferService={transferService}
          highlightJobId={transferHighlightJobId}
          triggerRef={transferTriggerRef}
          onClose={() => setTransferDrawerOpen(false)}
          onActiveCountChange={setActiveTransferCount}
        />
      )}

      {projectId && (
        <AnnotationInboxDrawer
          open={annotationInboxOpen}
          projectId={projectId}
          projectName={currentProject.name}
          demo={demo}
          annotationService={annotationService}
          triggerRef={annotationInboxTriggerRef}
          onClose={() => setAnnotationInboxOpen(false)}
          onUnreadCountChange={setUnreadMentionCount}
        />
      )}

      {projectId && (
        <CommandPalette
          open={commandPaletteOpen}
          onOpen={() => setCommandPaletteOpen(true)}
          onClose={() => setCommandPaletteOpen(false)}
          project={currentProject}
          projects={projects}
          spaces={spacesList}
          demo={demo}
          knowledgeAssistantEnabled={knowledgeAssistantEnabled}
          canViewAuditLogs={
            demo ||
            currentProject.role === "administrator" ||
            organizationAdministrator
          }
          triggerRef={commandPaletteTriggerRef}
          onSelectRoute={(routeId) => {
            setCommandPaletteOpen(false);
            openRoute(routeId);
          }}
          onSelectProject={(project) => {
            setCommandPaletteOpen(false);
            onSelectProject(project);
          }}
          onSelectSpace={(spaceId) => {
            setCommandPaletteOpen(false);
            if (onSelectSpaceFromPalette) onSelectSpaceFromPalette(spaceId);
            else openRoute("spaces");
          }}
          onOpenDocument={(documentId, locale, spaceId) => {
            setCommandPaletteOpen(false);
            if (onOpenDocumentFromPalette) {
              onOpenDocumentFromPalette(documentId, locale, spaceId);
            } else {
              openRoute("spaces");
            }
          }}
          onCreateFromTemplate={() => {
            setCommandPaletteOpen(false);
            if (onCreateFromTemplateFromPalette) {
              onCreateFromTemplateFromPalette();
            } else {
              openRoute("templates");
            }
          }}
          onToggleAnnotationInbox={() => {
            setCommandPaletteOpen(false);
            setKnowledgeOpen(false);
            setTransferDrawerOpen(false);
            setAnnotationInboxOpen((prev) => !prev);
          }}
          onToggleTransferDrawer={() => {
            setCommandPaletteOpen(false);
            setKnowledgeOpen(false);
            setAnnotationInboxOpen(false);
            setTransferDrawerOpen((prev) => !prev);
          }}
          onToggleKnowledgeAssistant={() => {
            setCommandPaletteOpen(false);
            setTransferDrawerOpen(false);
            setAnnotationInboxOpen(false);
            setKnowledgeOpen((prev) => !prev);
          }}
        />
      )}
    </div>
  );
};
