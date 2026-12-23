import { randomId } from "../../utils/randomId.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  type SiteService,
  type SiteContext,
  type Site,
  type SiteDraft,
  type SiteDeactivation,
  type SiteEntrypointService,
  liveSiteDescriptor,
  siteEntryAddress,
} from "../../services/siteService.ts";
import type { SiteRuntimeService } from "../../services/siteRuntimeService.ts";
import {
  type CoreProjectMember,
  type TeamService,
} from "../../services/teamService.ts";

import { SiteNavigationTab } from "./SiteNavigationTab.tsx";
import { SiteThemeTab } from "./SiteThemeTab.tsx";
import { themePresetLabel } from "./siteTheme.ts";
import { SitePreviewTab } from "./SitePreviewTab.tsx";
import { SitePublicationTab } from "./SitePublicationTab.tsx";
import { SiteSourcesTab } from "./SiteSourcesTab.tsx";
import { SiteAccessTab } from "./SiteAccessTab.tsx";
import { SiteEntrypointsTab } from "./SiteEntrypointsTab.tsx";
import { SiteAiSettingsSection } from "./SiteAiSettingsSection.tsx";
import { SiteSettingsDistributionSection } from "./SiteSettingsDistributionSection.tsx";
import { type SiteDistributionService } from "../../services/siteDistributionService.ts";
import { OpenLiveSiteButton } from "./OpenLiveSiteButton.tsx";
import { formatSnapshotPrefix } from "./sitePublications.ts";
import {
  deactivationRequestEnabled,
  servingBadge,
} from "./siteDeactivation.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  CopyableId,
  DataTable,
  DetailPage,
  DialogTitleWithHelp,
  FormActions,
  FormField,
  ListPage,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
  TableRowActions,
  copyTextToClipboard,
  type DataTableColumn,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  LocaleChips,
  LocaleSelect,
  localeDisplayName,
} from "../common/localeControls.tsx";

const templates = [
  { id: "help-center", name: "Help Center" },
  { id: "developer-portal", name: "Developer Portal" },
  { id: "internal-knowledge", name: "Internal Knowledge" },
  { id: "partner-portal", name: "Partner Portal" },
  { id: "blank", name: "Blank Site" },
] as const;

const SITE_TABS = [
  { id: "overview", label: "概览", icon: "space_dashboard" },
  { id: "sources", label: "内容来源", icon: "layers" },
  { id: "navigation", label: "导航", icon: "hub" },
  { id: "theme", label: "主题与模板", icon: "tune" },
  { id: "preview", label: "预览与解析", icon: "menu_book" },
  { id: "publications", label: "发布", icon: "public" },
  { id: "access", label: "访问与鉴权", icon: "shield" },
  { id: "entrypoints", label: "域名与入口", icon: "language" },
  { id: "settings", label: "设置", icon: "settings" },
] as const;

type SiteTabId = (typeof SITE_TABS)[number]["id"];

/**
 * 行内快速复制站点地址：只渲染一个图标按钮，Tooltip 展示完整地址，点击即复制，
 * 避免在列表里渲染整条 URL 挤占「站点 / 地址」列宽度。
 * 2026-11-25 用户直报：复制成功只切换图标为对勾，不再渲染行内「已复制」文案。
 */
function CopySiteAddressButton({
  address,
  siteName,
}: {
  address: string;
  siteName: string;
}) {
  const [copied, setCopied] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const subject = `${siteName} 站点地址`;
  const handleCopy = () => {
    void copyTextToClipboard(address).then((ok) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (ok) {
        setCopied(true);
        setAnnouncement(`已复制 ${subject}`);
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          setAnnouncement("");
          timerRef.current = null;
        }, 2000);
      } else {
        setAnnouncement("无法访问剪贴板，请手动复制。");
      }
    });
  };
  return (
    <TooltipProvider delayDuration={150}>
      <span
        data-copy-site-address={address}
        className="inline-flex items-center gap-1"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copied ? `已复制 ${subject}` : `复制 ${subject}`}
              title={copied ? "已复制" : "复制站点地址"}
              className="text-muted-foreground hover:text-foreground"
              onClick={handleCopy}
            >
              <ConsoleIcon name={copied ? "check" : "content_copy"} size={13} />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs break-all font-mono text-xs">
            {address}
          </TooltipContent>
        </Tooltip>
        <span role="status" aria-live="polite" className="sr-only">
          {announcement}
        </span>
      </span>
    </TooltipProvider>
  );
}

/**
 * 成员下拉选项兜底：当前值（当前账号 / 既有负责人）不在成员名单时补一项，
 * 避免负责人是已移除成员或名单加载失败时下拉框显示为空。
 */
// DataTable 的行级 memo 比较 getRowProps 引用，不能在渲染里内联新建。
const siteRowProps = () => ({ "data-testid": "site-row" });
const getSiteRowKey = (s: Site) => s.siteId;

function ensureOption(
  options: { value: string; label: string }[],
  value: string,
  label: string,
): { value: string; label: string }[] {
  if (!value || options.some((option) => option.value === value)) {
    return options;
  }
  return [...options, { value, label }];
}

export function SiteManagementView({
  currentProject,
  service,
  entrypointService,
  runtimeService,
  distributionService,
  demo = false,
  initialSiteId,
  initialCreateOpen = false,
  initialSiteTab = null,
}: {
  currentProject: Project;
  service?: SiteService;
  /** P3-T024 test/demo injection; the default path always uses real Core. */
  entrypointService?: SiteEntrypointService;
  runtimeService?: SiteRuntimeService;
  distributionService?: SiteDistributionService;
  /** fixture 演示模式：负责人下拉改用离线成员名单。 */
  demo?: boolean;
  initialSiteId?: string | null;
  /** P3-T013 引导串联深链：首开新建对话；仅首次站点打开消费一次。 */
  initialCreateOpen?: boolean;
  initialSiteTab?: string | null;
}) {
  const consoleServices = useConsoleServices(demo);
  const initial = useMemo(
    () => service ?? consoleServices.site,
    [service, consoleServices],
  );
  const distributionClient = useMemo<SiteDistributionService>(
    () =>
      distributionService ??
      consoleServices.createSiteDistribution({ projectId: currentProject.id }),
    [currentProject.id, consoleServices, distributionService],
  );
  const teamService: TeamService = consoleServices.team;
  const [client, setClient] = useState<SiteService>(initial);
  const [context, setContext] = useState<SiteContext | null>(null);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null),
    [message, setMessage] = useState("");
  const [createOpen, setCreateOpen] = useState(initialCreateOpen);
  const initialSiteTabRef = useRef<string | null>(initialSiteTab);
  const [search, setSearch] = useState(""),
    [access, setAccess] = useState("all");
  const [selected, setSelected] = useState<Tagged<Site> | null>(null),
    [draft, setDraft] = useState<SiteDraft | null>(null);
  const [owner, setOwner] = useState(""),
    [tab, setTab] = useState<SiteTabId>("overview");
  const [settingsSubTab, setSettingsSubTab] = useState<
    "draft" | "ai" | "distribution"
  >("draft");
  const [aiDirty, setAiDirty] = useState(false);
  const [distributionDirty, setDistributionDirty] = useState(false);
  const [pendingMainTab, setPendingMainTab] = useState<SiteTabId | null>(null);
  const [pendingSettingsSubTab, setPendingSettingsSubTab] = useState<
    "draft" | "ai" | "distribution" | null
  >(null);
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [deactivateOpen, setDeactivateOpen] = useState(false),
    [deactivateAck, setDeactivateAck] = useState(false),
    [deactivateReason, setDeactivateReason] = useState(""),
    [deactivation, setDeactivation] = useState<SiteDeactivation | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [createName, setCreateName] = useState(""),
    [createTemplate, setCreateTemplate] = useState<string>(templates[0].id),
    [createOwner, setCreateOwner] = useState("");
  const seq = useRef(0),
    intent = useRef(randomId()),
    createOwnerInitialized = useRef(false);
  useEffect(() => {
    if (context && !createOwnerInitialized.current) {
      createOwnerInitialized.current = true;
      setCreateOwner(context.project.authorization.principalId);
    }
  }, [context]);
  const heading = useRef<HTMLHeadingElement>(null),
    newButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setClient(initial);
  }, [initial]);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const c = await client.load(currentProject.id);
      if (n === seq.current) setContext(c);
    } catch (e) {
      if (n === seq.current) {
        setContext(null);
        setError(e instanceof Error ? e : new Error("加载失败"));
      }
    } finally {
      if (n === seq.current) setLoading(false);
    }
    // 负责人下拉的成员名单：非阻塞加载，失败时仅退化为“当前账号/既有负责人”兜底项。
    void (async () => {
      try {
        const items = [];
        const seenCursors = new Set<string>();
        let cursor: string | undefined;
        for (let pages = 0; pages < 20; pages += 1) {
          const result = await teamService.listProjectMembers(
            currentProject.id,
            { limit: 100, cursor },
          );
          items.push(...result.items);
          if (
            !result.nextCursor ||
            result.nextCursor === cursor ||
            seenCursors.has(result.nextCursor)
          ) {
            break;
          }
          seenCursors.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        if (n === seq.current) setMembers(items);
      } catch {
        // 名单不可用时保持空列表，选项由 ensureOption 兜底。
      }
    })();
  }, [client, currentProject.id, teamService]);
  useEffect(() => {
    openedInitial.current = null;
    setContext(null);
    setSelected(null);
    setDraft(null);
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const openSite = async (id: string, requestedTab?: string) => {
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const result = await client.get(id);
      if (n !== seq.current) return;
      setSelected(result);
      setDraft(structuredClone(result.value.draft));
      setOwner(result.value.ownerUserId);
      setDeactivation(null);
      setSettingsSubTab("draft");
      setAiDirty(false);
      setDistributionDirty(false);
      setPendingMainTab(null);
      setPendingSettingsSubTab(null);
      const deepTab = initialSiteTabRef.current;
      initialSiteTabRef.current = null;
      const nextTab = requestedTab ?? deepTab ?? "overview";
      setTab(
        SITE_TABS.some((item) => item.id === nextTab)
          ? (nextTab as SiteTabId)
          : "overview",
      );
      requestAnimationFrame(() => heading.current?.focus());
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("读取失败"));
    } finally {
      if (n === seq.current) setBusy(false);
    }
  };
  const syncSiteUpdate = (updated: Tagged<Site>, nextMessage?: string) => {
    const isSelectedDirty = Boolean(
      selected &&
      draft &&
      JSON.stringify({
        ...selected.value.draft,
        includeNonKdocFiles: selected.value.draft.includeNonKdocFiles ?? true,
      }) !==
        JSON.stringify({
          ...draft,
          includeNonKdocFiles: draft.includeNonKdocFiles ?? true,
        }),
    );
    setSelected((prev) =>
      prev?.value.siteId === updated.value.siteId ? updated : prev,
    );
    setDraft((prevDraft) => {
      if (selected?.value.siteId !== updated.value.siteId) return prevDraft;
      if (!isSelectedDirty || !prevDraft) {
        return structuredClone(updated.value.draft);
      }
      return {
        ...prevDraft,
        accessMode: updated.value.draft.accessMode,
        themePreset: updated.value.draft.themePreset,
      };
    });
    if (selected?.value.siteId === updated.value.siteId) {
      setOwner(updated.value.ownerUserId);
    }
    setContext((c) =>
      c
        ? {
            ...c,
            sites: c.sites.map((s) =>
              s.siteId === updated.value.siteId ? updated.value : s,
            ),
          }
        : c,
    );
    if (nextMessage) setMessage(nextMessage);
  };
  const applySaved = (result: Tagged<Site>) => {
    setSelected(result);
    setDraft(structuredClone(result.value.draft));
    setOwner(result.value.ownerUserId);
    setContext((c) =>
      c
        ? {
            ...c,
            sites: c.sites.map((s) =>
              s.siteId === result.value.siteId ? result.value : s,
            ),
          }
        : c,
    );
    setMessage("已保存到站点草稿；当前发布版本保持不变。");
  };
  const openedInitial = useRef<string | null>(null);
  useEffect(() => {
    // Hash navigation can change the deep link without remounting this view:
    // re-apply the requested tab and reopen the exact site when the pair
    // changes, so an already-mounted detail never silently ignores it.
    const key = initialSiteId
      ? `${initialSiteId}:${initialSiteTab ?? ""}`
      : null;
    if (context && initialSiteId && openedInitial.current !== key) {
      openedInitial.current = key;
      if (initialSiteTab) initialSiteTabRef.current = initialSiteTab;
      void openSite(initialSiteId);
    }
  }, [context, initialSiteId, initialSiteTab, loading]);
  const mutate = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      await run();
    } catch (e) {
      setError(e instanceof Error ? e : new Error("操作失败"));
    } finally {
      setBusy(false);
    }
  };
  const patch = <K extends keyof SiteDraft>(key: K, value: SiteDraft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  const memberOptions = useMemo(
    () =>
      members.map((m) => ({
        value: m.userId,
        label: m.displayName || m.userId,
      })),
    [members],
  );
  const createOwnerOptions = useMemo(
    () =>
      ensureOption(
        memberOptions,
        context?.project.authorization.principalId ?? "",
        "当前账号",
      ),
    [memberOptions, context],
  );
  const ownerOptions = useMemo(() => {
    if (!selected) return memberOptions;
    return ensureOption(
      memberOptions,
      owner,
      selected.value.ownerDisplayName ?? owner,
    );
  }, [memberOptions, selected, owner]);
  const administrator = context?.project.authorization.role === "administrator";
  const frozen = context?.project.lifecycle === "archived";
  const canEdit = Boolean(
    selected &&
    !frozen &&
    (administrator ||
      selected.value.ownerUserId ===
        context?.project.authorization.principalId),
  );
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const normalizeDraftForCompare = (value: SiteDraft) => ({
    ...value,
    includeNonKdocFiles: value.includeNonKdocFiles ?? true,
  });
  const dirty = Boolean(
    selected &&
    draft &&
    JSON.stringify(normalizeDraftForCompare(selected.value.draft)) !==
      JSON.stringify(normalizeDraftForCompare(draft)),
  );
  const pins = useMemo(
    () => context?.pins.value.siteIds ?? [],
    [context?.pins.value.siteIds],
  );
  const resetFilters = useCallback(() => {
    setSearch("");
    setAccess("all");
  }, []);
  const handleRetryLoad = useCallback(() => {
    void load();
  }, [load]);
  const openSiteRef = useRef(openSite);
  openSiteRef.current = openSite;
  const togglePinRef = useRef<(site: Site) => void>(() => {});
  const columns: readonly DataTableColumn<Site>[] = useMemo<
    readonly DataTableColumn<Site>[]
  >(
    () => [
      {
        id: "site",
        header: "站点 / 地址",
        cell: (s) => {
          const address = siteEntryAddress(s);
          return (
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-accent text-primary">
                <ConsoleIcon name="public" size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto p-0 font-semibold text-foreground hover:text-primary"
                    disabled={busy}
                    onClick={() => void openSiteRef.current(s.siteId)}
                  >
                    {s.draft.name}
                  </Button>
                  {pins.includes(s.siteId) && (
                    <StatusBadge tone="accent">已固定</StatusBadge>
                  )}
                  {address && (
                    <CopySiteAddressButton
                      address={address}
                      siteName={s.draft.name}
                    />
                  )}
                </div>
                {!address && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    尚未配置访问地址
                  </p>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: "access",
        header: "草稿访问模式",
        cell: (s) => (
          <StatusBadge
            tone={s.draft.accessMode === "public" ? "info" : "warning"}
          >
            {s.draft.accessMode === "public" ? "公开 · 草稿" : "受限 · 草稿"}
          </StatusBadge>
        ),
      },
      {
        id: "publication",
        header: "当前发布版本",
        cell: (s) =>
          s.currentPublicationId ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge tone="success" dot>
                已发布
              </StatusBadge>
              {typeof s.currentSnapshotNo === "number" &&
                s.currentSnapshotNo >= 1 && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatSnapshotPrefix(s.currentSnapshotNo)}
                  </span>
                )}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              尚无当前发布版本
            </span>
          ),
      },
      {
        id: "owner",
        header: "负责人",
        cell: (s) => (
          <span className="font-medium text-foreground">
            {s.ownerDisplayName ?? "已移除成员"}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (s) => {
          const isPinned = pins.includes(s.siteId);
          const liveUrl = liveSiteDescriptor(s).url;
          return (
            <TableRowActions
              leadingSlot={
                <OpenLiveSiteButton
                  site={s}
                  compact
                  size="xs"
                  testId={`site-row-live-${s.siteId}`}
                  onOpenEntrypoints={() =>
                    void openSiteRef.current(s.siteId, "entrypoints")
                  }
                />
              }
              inlineActions={[
                {
                  id: "open-site",
                  label: "打开站点",
                  disabled: busy,
                  onClick: () => void openSiteRef.current(s.siteId),
                },
              ]}
              overflowAriaLabel={`更多操作：${s.draft.name}`}
              overflowDisabled={busy}
              overflowActions={[
                ...(liveUrl
                  ? [
                      {
                        id: "copy-live-url",
                        label: "复制站点链接",
                        icon: "content_copy",
                        onSelect: () => {
                          void copyTextToClipboard(liveUrl).then((copied) => {
                            setMessage(
                              copied
                                ? `已复制站点访问地址：${liveUrl}`
                                : "无法访问剪贴板，请手动复制。",
                            );
                          });
                        },
                      },
                    ]
                  : []),
                {
                  id: "site-settings",
                  label: "站点设置",
                  icon: "settings",
                  disabled: busy,
                  onSelect: () =>
                    void openSiteRef.current(s.siteId, "settings"),
                },
                {
                  id: "toggle-pin",
                  label: isPinned ? "取消固定" : "固定到总览",
                  icon: "star",
                  disabled:
                    !administrator ||
                    frozen ||
                    busy ||
                    (!isPinned && pins.length >= 3),
                  disabledReason:
                    !isPinned && pins.length >= 3
                      ? "总览最多固定 3 个站点"
                      : undefined,
                  onSelect: () => togglePinRef.current(s),
                },
              ]}
            />
          );
        },
      },
    ],
    [administrator, busy, frozen, pins],
  );
  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载发布站点…"
      />
    );
  if (!context)
    return (
      <AsyncState
        state="error"
        variant="page"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法打开发布站点"
        primaryAction={{ label: "重试加载", onClick: handleRetryLoad }}
        secondaryAction={{
          label: "重新登录",
          onClick: () => (window.location.hash = "#/login"),
        }}
      />
    );
  const filtered = context.sites.filter(
    (s) =>
      (!search ||
        `${s.draft.name} ${s.draft.canonicalUrl} ${s.slug ?? ""} ${siteEntryAddress(s)} ${s.ownerDisplayName ?? ""} ${s.ownerUserId}`
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (access === "all" || s.draft.accessMode === access),
  );
  const goBackToList = () => {
    setSelected(null);
    setDraft(null);
    setError(null);
    setMessage("");
    setDiscardOpen(false);
    setAiDirty(false);
    setDistributionDirty(false);
    setSettingsSubTab("draft");
    setPendingMainTab(null);
    setPendingSettingsSubTab(null);
    requestAnimationFrame(() => newButton.current?.focus());
  };
  const handleBackToList = () => {
    if (dirty || aiDirty || distributionDirty) {
      setDiscardOpen(true);
      return;
    }
    goBackToList();
  };
  const handleDetailTabChange = (nextTab: SiteTabId) => {
    if (nextTab === tab) return;
    if (tab === "settings" && (aiDirty || distributionDirty)) {
      setPendingMainTab(nextTab);
      return;
    }
    setTab(nextTab);
  };
  const handleSettingsSubTabChange = (nextSubTab: string) => {
    const target = nextSubTab as "draft" | "ai" | "distribution";
    if (target === settingsSubTab) return;
    const activeDirty =
      (settingsSubTab === "draft" && dirty) ||
      (settingsSubTab === "ai" && aiDirty) ||
      (settingsSubTab === "distribution" && distributionDirty);
    if (activeDirty) {
      setPendingSettingsSubTab(target);
      return;
    }
    setSettingsSubTab(target);
  };
  const togglePin = (site: Site) => {
    void mutate(async () => {
      const result = await client.pin(
        currentProject.id,
        pins.includes(site.siteId)
          ? pins.filter((id) => id !== site.siteId)
          : [...pins, site.siteId],
        context.pins.etag,
      );
      setContext((c) => (c ? { ...c, pins: result } : c));
      setMessage("总览固定项已保存。");
    });
  };
  togglePinRef.current = togglePin;
  const resetCreateForm = () => {
    setCreateName("");
    setCreateTemplate(templates[0].id);
    setCreateOwner(context.project.authorization.principalId);
    setError(null);
    intent.current = randomId();
  };
  const createSite = () =>
    void mutate(async () => {
      if (!createName.trim()) {
        setError(new Error("站点名称不能为空。"));
        return;
      }
      const result = await client.create(
        currentProject.id,
        {
          name: createName.trim(),
          template: createTemplate as "help-center",
          ownerUserId: createOwner.trim(),
        },
        intent.current,
      );
      notifyNavCountsChanged("sites");
      setContext((c) => (c ? { ...c, sites: [...c.sites, result.value] } : c));
      setCreateOpen(false);
      setSelected(result);
      setDraft(structuredClone(result.value.draft));
      setOwner(result.value.ownerUserId);
      setTab("overview");
      requestAnimationFrame(() => heading.current?.focus());
    });

  if (!selected || !draft) {
    return (
      <>
        <ListPage
          as="main"
          data-testid="site-management"
          header={{
            title: "发布站点",
            headingRef: heading,
            description: "管理项目的知识发布渠道、负责人及总览展示。",
            actions: (
              <Button
                ref={newButton}
                type="button"
                size="sm"
                disabled={!administrator || frozen || busy}
                onClick={() => {
                  resetCreateForm();
                  setCreateOpen(true);
                  setError(null);
                }}
              >
                <ConsoleIcon name="add" size={14} />
                新建站点
              </Button>
            ),
          }}
          contextBanner={
            frozen
              ? {
                  tone: "warning",
                  icon: "archive",
                  title: "项目已归档：站点保持可读，新建及配置修改已冻结。",
                  "data-testid": "sites-archived-banner",
                }
              : undefined
          }
          summaryBar={{
            ariaLabel: "站点摘要",
            "data-testid": "site-summary-bar",
            items: [
              {
                id: "total",
                label: "全部站点",
                value: context.sites.length,
                emphasis: true,
              },
              {
                id: "published",
                label: "当前发布版本",
                value: context.sites.filter(
                  (s) => s.currentPublicationId !== null,
                ).length,
                tone: "success",
              },
              {
                id: "pinned",
                label: "固定到总览",
                value: `${pins.length} / 3`,
                tone: "accent",
              },
              {
                id: "public",
                label: "公开草稿",
                value: context.sites.filter(
                  (s) => s.draft.accessMode === "public",
                ).length,
                tone: "info",
              },
            ],
            hint: `最多固定 3 个重点站点${pins.length ? "，按固定顺序在项目总览展示" : "，未设置时默认展示前 3 个"}`,
          }}
          filterToolbar={{
            searchValue: search,
            onSearchChange: setSearch,
            searchAriaLabel: "搜索站点",
            searchPlaceholder: "搜索站点名称、地址或负责人…",
            hasActiveFilters: Boolean(search) || access !== "all",
            onReset: () => {
              setSearch("");
              setAccess("all");
            },
            resetLabel: "清除筛选",
            filters: [
              {
                id: "site-access-filter",
                label: "访问草稿模式过滤",
                value: access,
                onChange: setAccess,
                options: [
                  { value: "all", label: "全部访问模式" },
                  { value: "public", label: "公开草稿" },
                  { value: "restricted", label: "受限草稿" },
                ],
              },
            ],
            trailing: (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void load()}
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新站点
              </Button>
            ),
          }}
          footer={
            <p className="text-xs text-muted-foreground">
              快照生成、候选构建、预览、显式激活与历史制品回滚在站点的「发布」页签内完成。
            </p>
          }
        >
          {error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
            >
              <span className="min-w-0 flex-1">{error.message}</span>
              {conflict && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void load()}
                >
                  重新加载服务器内容
                </Button>
              )}
            </div>
          ) : undefined}
          {message ? (
            <div
              role="status"
              className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
            >
              {message}
            </div>
          ) : undefined}
          <Section ariaLabel="发布站点列表" variant="flush">
            <DataTable
              ariaLabel="全部发布站点"
              columns={columns}
              rows={filtered}
              getRowKey={getSiteRowKey}
              getRowProps={siteRowProps}
              emptyTitle="还没有发布站点"
              emptyDescription="创建统一 Site，使用模板初始化草稿配置。"
              filtered={filtered.length === 0 && context.sites.length > 0}
              noResultsTitle="没有匹配的站点"
              noResultsDescription="调整关键词或访问模式筛选。"
              onResetFilters={resetFilters}
            />
          </Section>
        </ListPage>
        {createOpen && (
          <Dialog
            open={createOpen}
            onOpenChange={(open) => {
              if (!busy) {
                setCreateOpen(open);
                if (!open) resetCreateForm();
              }
            }}
          >
            <DialogContent
              layout="panel"
              size="lg"
              showCloseButton={!busy}
              aria-describedby={undefined}
            >
              <OverlayFocusRestorer />
              <DialogHeader>
                <DialogTitleWithHelp help="模板只初始化草稿，创建后可自由调整配置。">
                  新建站点
                </DialogTitleWithHelp>
              </DialogHeader>
              <form
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
                onChange={() => {
                  intent.current = randomId();
                }}
                onSubmit={(e) => {
                  e.preventDefault();
                  createSite();
                }}
              >
                <DialogBody>
                  {error && (
                    <div
                      role="alert"
                      className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-[13px] text-destructive-surface-foreground"
                    >
                      {error.message}
                    </div>
                  )}
                  <FormField id="create-site-name" label="站点名称" required>
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        autoFocus
                        required
                        maxLength={200}
                        disabled={busy}
                        value={createName}
                        onChange={(e) => setCreateName(e.target.value)}
                      />
                    )}
                  </FormField>
                  <Field>
                    <FieldLabel htmlFor="create-site-template">
                      创建模板
                    </FieldLabel>
                    <SelectControl
                      id="create-site-template"
                      value={createTemplate}
                      onChange={setCreateTemplate}
                      disabled={busy}
                      options={templates.map((t) => ({
                        value: t.id,
                        label: t.name,
                      }))}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="create-site-owner">负责人</FieldLabel>
                    <SelectControl
                      id="create-site-owner"
                      value={createOwner}
                      onChange={setCreateOwner}
                      disabled={busy}
                      required
                      options={createOwnerOptions}
                    />
                    <FieldDescription>
                      默认为当前账号；负责人须为同项目成员。
                    </FieldDescription>
                  </Field>
                </DialogBody>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setCreateOpen(false);
                      resetCreateForm();
                    }}
                  >
                    取消
                  </Button>
                  <Button type="submit" disabled={busy}>
                    {busy ? "创建中…" : "创建站点"}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </>
    );
  }

  const currentDirty = dirty;
  const overviewPanel = (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <Section
        title="已保存的站点草稿"
        description="草稿修改与新的批准不会改变当前发布版本。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTab("entrypoints")}
            >
              域名与入口
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTab("settings")}
            >
              编辑草稿设置
            </Button>
          </div>
        }
      >
        <div className="rounded-xl border border-primary/25 bg-accent p-4">
          <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
            <ConsoleIcon name="cloud_done" size={16} className="text-primary" />
            当前线上版本
          </h3>
          <div className="mt-2">
            {selected.value.currentPublicationId ? (
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="success" dot>
                  已激活
                </StatusBadge>
                <CopyableId
                  value={selected.value.currentPublicationId}
                  label="发布版本 ID"
                  display={
                    selected.value.currentSnapshotNo
                      ? `#${selected.value.currentSnapshotNo}`
                      : "已上线"
                  }
                />
              </div>
            ) : (
              <p className="text-sm text-foreground">尚无当前线上版本</p>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            需要生成快照、构建候选，并在「发布」页签显式激活。
          </p>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
          {[
            ["默认语言", selected.value.draft.defaultLocale],
            ["可读 slug", selected.value.slug ?? "未生成"],
            [
              "主访问地址",
              siteEntryAddress(selected.value) ||
                "未配置（前往「域名与入口」）",
            ],
            ["基础路径", selected.value.draft.basePath],
            [
              "访问模式",
              selected.value.draft.accessMode === "public"
                ? "公开访问"
                : "受限访问",
            ],
            ["模板与预设", themePresetLabel(selected.value.draft.themePreset)],
            ["生命周期", selected.value.lifecycle],
          ].map(([k, v]) => (
            <div key={String(k)}>
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="mt-1 break-all font-medium text-foreground">
                {v}
              </dd>
            </div>
          ))}
        </dl>
      </Section>
      <aside className="space-y-4">
        <Section title="站点负责人" headingLevel="h2" variant="muted">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">
              {selected.value.ownerDisplayName ?? "已移除成员"}
            </span>
            <CopyableId
              value={selected.value.ownerUserId}
              label="负责人 ID"
              truncate={{ head: 8, tail: 4 }}
            />
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            负责人为同项目成员，可编辑站点草稿并执行构建、激活与回滚。
          </p>
        </Section>
        <div className="rounded-xl border border-border bg-surface p-5 text-xs leading-relaxed text-secondary-foreground">
          快照、候选构建、显式激活与发布历史集中在「发布」页签；停用线上服务在「设置」中显式执行。
        </div>
      </aside>
    </div>
  );

  const settingsPanel = (
    <Tabs
      value={settingsSubTab}
      onValueChange={handleSettingsSubTabChange}
      className="space-y-4"
    >
      <TabsList aria-label="站点设置分类">
        <TabsTrigger value="draft" data-testid="site-settings-tab-draft">
          站点草稿设置
        </TabsTrigger>
        <TabsTrigger value="ai" data-testid="site-settings-tab-ai">
          AI 检索与问答
        </TabsTrigger>
        <TabsTrigger
          value="distribution"
          data-testid="site-settings-tab-distribution"
        >
          SEO 与 AI 分发
        </TabsTrigger>
      </TabsList>

      <TabsContent value="draft">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-3.5">
            <Section
              title="站点草稿设置"
              description="保存仅写入站点草稿配置，生效需要后续构建并显式激活新的发布版本。模板不限制后续配置。"
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void mutate(async () =>
                    applySaved(
                      await client.save(
                        selected.value.siteId,
                        {
                          ...draft,
                          includeNonKdocFiles:
                            draft.includeNonKdocFiles ?? true,
                        },
                        selected.etag,
                      ),
                    ),
                  );
                }}
              >
                <fieldset disabled={!canEdit || busy} className="space-y-3.5">
                  <FormField id="site-name" label="站点名称" required>
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        required
                        maxLength={200}
                        value={draft.name}
                        onChange={(e) => patch("name", e.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField id="site-description" label="站点说明">
                    {(controlProps) => (
                      <Textarea
                        {...controlProps}
                        rows={3}
                        maxLength={2000}
                        value={draft.description}
                        onChange={(e) => patch("description", e.target.value)}
                      />
                    )}
                  </FormField>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField id="site-base-path" label="基础路径" required>
                      {(controlProps) => (
                        <Input
                          {...controlProps}
                          required
                          value={draft.basePath}
                          onChange={(e) => patch("basePath", e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField
                      id="site-canonical-url"
                      label="SEO 规范链接覆写（可选）"
                      description="留空则自动使用主访问入口地址；此字段不用于路由或打开站点。"
                    >
                      {(controlProps) => (
                        <Input
                          {...controlProps}
                          placeholder="https://help.example.com"
                          value={draft.canonicalUrl}
                          onChange={(e) =>
                            patch("canonicalUrl", e.target.value)
                          }
                        />
                      )}
                    </FormField>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    <span className="min-w-0 break-words">
                      站点对外地址由主访问入口决定；基础路径仅作草稿配置说明，不参与入口路由。
                    </span>
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="h-auto shrink-0 p-0"
                      onClick={() => setTab("entrypoints")}
                    >
                      前往「域名与入口」→
                    </Button>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="site-default-locale">
                        默认语言 <span aria-hidden="true">*</span>
                      </FieldLabel>
                      <LocaleSelect
                        id="site-default-locale"
                        value={draft.defaultLocale}
                        onChange={(next) => {
                          const normalized = next.trim();
                          if (!normalized) return;
                          // 合同要求启用语言必须包含默认语言：切换默认语言时自动并入。
                          const exists = draft.enabledLocales.some(
                            (l) => l.toLowerCase() === normalized.toLowerCase(),
                          );
                          patch(
                            "defaultLocale",
                            normalized as SiteDraft["defaultLocale"],
                          );
                          if (!exists) {
                            patch("enabledLocales", [
                              ...draft.enabledLocales,
                              normalized,
                            ]);
                          }
                          if (draft.missingLocalePolicy === "fallback") {
                            patch("fallbackLocale", normalized);
                          }
                        }}
                        disabled={!canEdit || busy}
                      />
                      <FieldDescription>
                        站点根地址与「显式回退」都使用默认语言。
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel>启用语言</FieldLabel>
                      <LocaleChips
                        values={draft.enabledLocales}
                        defaultLocale={draft.defaultLocale}
                        disabled={!canEdit || busy}
                        onChange={(next) => patch("enabledLocales", next)}
                      />
                      <FieldDescription>
                        每种语言独立解析已批准修订；默认语言必须保留。
                      </FieldDescription>
                    </Field>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="site-missing-locale">
                        缺失语言策略
                      </FieldLabel>
                      <SelectControl
                        id="site-missing-locale"
                        aria-label="缺失语言策略"
                        value={draft.missingLocalePolicy}
                        onChange={(val) => {
                          patch(
                            "missingLocalePolicy",
                            val as SiteDraft["missingLocalePolicy"],
                          );
                          if (val === "hide") patch("fallbackLocale", null);
                          else patch("fallbackLocale", draft.defaultLocale);
                        }}
                        disabled={!canEdit || busy}
                        options={[
                          { value: "hide", label: "告警并隐藏" },
                          { value: "fallback", label: "显式回退" },
                        ]}
                      />
                      <FieldDescription>
                        默认缺失目标语言时告警并隐藏；显式回退始终标注未翻译。
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel>回退语言</FieldLabel>
                      <div className="flex min-h-9 flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-sm">
                        {draft.missingLocalePolicy === "fallback" ? (
                          <span className="font-medium text-foreground">
                            {localeDisplayName(draft.defaultLocale)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            未启用（缺失语言告警并隐藏）
                          </span>
                        )}
                      </div>
                      <FieldDescription>
                        显式回退固定使用默认语言内容；发布时会在快照诊断中校验一致性。
                      </FieldDescription>
                    </Field>
                  </div>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="site-include-non-kdoc-files"
                      checked={draft.includeNonKdocFiles ?? true}
                      disabled={!canEdit || busy}
                      onCheckedChange={(checked) =>
                        patch("includeNonKdocFiles", checked === true)
                      }
                    />
                    <div className="space-y-1">
                      <FieldLabel htmlFor="site-include-non-kdoc-files">
                        包含非 KDoc 文件
                      </FieldLabel>
                      <FieldDescription>
                        默认开启。发布时自动包含内容来源中已批准的上传文件（PDF、Office、图片、文本等）与画板并固定到快照中，未批准草稿不会对外展示；关闭后仅发布
                        KDoc 文档。单个文件上限 100
                        MiB，且受站点发布包总大小上限限制。
                      </FieldDescription>
                    </div>
                  </Field>
                </fieldset>
                <FormActions
                  status={message || undefined}
                  dirty={currentDirty}
                  dirtyHint="站点草稿有未保存更改。"
                  saving={busy}
                  hideActions={!canEdit}
                  submitLabel="保存站点草稿"
                  cancelLabel="取消更改"
                  submitDisabled={busy || !currentDirty || conflict}
                  cancelDisabled={busy || !currentDirty}
                  onCancel={() => {
                    setDraft(structuredClone(selected.value.draft));
                    setError(null);
                    setMessage("");
                  }}
                />
              </form>
            </Section>
          </div>
          <aside className="space-y-3.5">
            <Section
              title="站点生命周期与在线状态"
              headingLevel="h2"
              ariaLabel="站点生命周期与在线状态"
            >
              <dl className="space-y-3 text-sm">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <dt className="text-muted-foreground">站点生命周期</dt>
                  <dd className="font-semibold text-foreground">
                    {selected.value.lifecycle === "active" ? "正常" : "已归档"}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <dt className="text-muted-foreground">线上访问服务</dt>
                  <dd>
                    <StatusBadge
                      tone={
                        servingBadge(selected.value).tone === "serving"
                          ? "success"
                          : "danger"
                      }
                      dot
                    >
                      {servingBadge(selected.value).label}
                    </StatusBadge>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">当前线上版本</dt>
                  <dd className="text-xs text-secondary-foreground">
                    {selected.value.currentPublicationId ? (
                      <CopyableId
                        value={selected.value.currentPublicationId}
                        label="发布版本 ID"
                        display={
                          selected.value.currentSnapshotNo
                            ? `#${selected.value.currentSnapshotNo}`
                            : "已上线"
                        }
                      />
                    ) : (
                      "尚无当前线上版本"
                    )}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 rounded-lg bg-muted px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
                边界说明：停用线上服务仅暂停线上访问，不删除历史发布版本
                记录；归档站点将冻结后续编辑与发布。
              </p>
              {deactivation && (
                <div
                  role="status"
                  className="mt-3 flex flex-wrap items-center gap-1 rounded-lg border border-destructive-border bg-destructive-surface px-2.5 py-2 text-xs text-destructive-surface-foreground"
                >
                  <span>
                    已于{" "}
                    {new Date(deactivation.deactivatedAt).toLocaleString(
                      "zh-CN",
                    )}{" "}
                    由
                  </span>
                  <span className="font-medium">
                    {deactivation.deactivatedByDisplayName ?? "已移除成员"}
                  </span>
                  <CopyableId
                    value={deactivation.deactivatedByUserId}
                    label="停用操作人 ID"
                    truncate={{ head: 8, tail: 4 }}
                  />
                  <span>
                    显式停用。
                    {deactivation.reason ? `原因：${deactivation.reason}` : ""}
                    编校、构建与激活记录不受影响；恢复服务需后续合同扩展。
                  </span>
                </div>
              )}
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="mt-4 w-full"
                disabled={
                  !deactivationRequestEnabled(selected.value, canEdit, busy)
                }
                onClick={() => {
                  setDeactivateAck(false);
                  setDeactivateReason("");
                  setError(null);
                  setDeactivateOpen(true);
                }}
              >
                停用线上服务…
              </Button>
            </Section>
            <Section title="负责人设置" headingLevel="h2">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (currentDirty) {
                    setError(
                      new Error("请先保存或取消草稿更改，再调整负责人。"),
                    );
                    return;
                  }
                  void mutate(async () =>
                    applySaved(
                      await client.owner(
                        selected.value.siteId,
                        owner,
                        selected.etag,
                      ),
                    ),
                  );
                }}
              >
                <Field>
                  <FieldLabel htmlFor="site-owner">负责人</FieldLabel>
                  <SelectControl
                    id="site-owner"
                    value={owner}
                    onChange={setOwner}
                    disabled={!administrator || frozen || busy}
                    required
                    options={ownerOptions}
                  />
                  <FieldDescription>
                    由项目管理员指定同项目成员。
                  </FieldDescription>
                </Field>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={
                    !administrator ||
                    frozen ||
                    busy ||
                    owner === selected.value.ownerUserId ||
                    conflict
                  }
                >
                  更新负责人
                </Button>
              </form>
            </Section>
            <Section title="两级保存与生效" headingLevel="h2" variant="muted">
              <ol className="space-y-3 text-sm text-muted-foreground">
                <li>1. 保存草稿：仅更新站点配置，不改变线上内容。</li>
                <li>
                  2.
                  构建与激活：在「发布」页签生成不可变快照、构建候选制品，核对差异后显式激活；构建成功不等于已激活。
                </li>
              </ol>
            </Section>
          </aside>
        </div>
      </TabsContent>

      <TabsContent value="ai">
        <SiteAiSettingsSection
          siteId={selected.value.siteId}
          canEdit={Boolean(canEdit)}
          frozen={frozen}
          demo={demo}
          onDirtyChange={setAiDirty}
        />
      </TabsContent>

      <TabsContent value="distribution">
        <SiteSettingsDistributionSection
          siteId={selected.value.siteId}
          accessMode={draft.accessMode}
          canEdit={Boolean(canEdit)}
          frozen={frozen}
          site={selected.value}
          service={distributionClient}
          demo={demo}
          onDirtyChange={setDistributionDirty}
        />
      </TabsContent>
    </Tabs>
  );

  return (
    <>
      <DetailPage<SiteTabId>
        header={{
          projectName: currentProject.name,
          parentLabel: "发布站点",
          currentLabel: selected.value.draft.name,
          hideBreadcrumb: true,
          onBack: handleBackToList,
          backLabel: "返回发布站点列表",
          backDisabled: busy,
          icon: "public",
          archived: selected.value.lifecycle === "archived",
          title: selected.value.draft.name,
          headingRef: heading,
          badges: (
            <>
              <StatusBadge
                tone={
                  selected.value.lifecycle === "archived"
                    ? "neutral"
                    : "success"
                }
                dot
              >
                {selected.value.lifecycle === "archived" ? "已归档" : "活跃"}
              </StatusBadge>
              <StatusBadge
                tone={
                  servingBadge(selected.value).tone === "serving"
                    ? "accent"
                    : "danger"
                }
                dot
              >
                {servingBadge(selected.value).label}
              </StatusBadge>
              <StatusBadge
                tone={
                  selected.value.draft.accessMode === "public"
                    ? "info"
                    : "warning"
                }
              >
                {selected.value.draft.accessMode === "public"
                  ? "公开草稿"
                  : "受限草稿"}
              </StatusBadge>
            </>
          ),
          description:
            selected.value.draft.description ||
            "独立发布渠道 · 草稿配置与当前发布版本分离",
          meta: (
            <>
              <span>
                基础路径：
                <span className="font-mono text-secondary-foreground">
                  {selected.value.draft.basePath}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span>默认语言：{selected.value.draft.defaultLocale}</span>
              <span aria-hidden="true">·</span>
              <span>
                负责人：{selected.value.ownerDisplayName ?? "已移除成员"}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                当前线上版本：
                {selected.value.currentPublicationId ? (
                  <span className="tabular-nums text-secondary-foreground">
                    {selected.value.currentSnapshotNo
                      ? `#${selected.value.currentSnapshotNo}`
                      : "已上线"}
                  </span>
                ) : (
                  <span className="text-secondary-foreground">尚无</span>
                )}
              </span>
              {siteEntryAddress(selected.value) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <span>
                      {selected.value.primaryEntrypoint?.url
                        ? "主入口："
                        : "平台地址："}
                    </span>
                    <CopySiteAddressButton
                      address={siteEntryAddress(selected.value)}
                      siteName={selected.value.draft.name}
                    />
                  </span>
                </>
              )}
            </>
          ),
          actions: (
            <OpenLiveSiteButton
              site={selected.value}
              size="sm"
              hideUrlLine
              showCopyLink={false}
              testId="site-header-live"
              onOpenEntrypoints={() => setTab("entrypoints")}
            />
          ),
        }}
        tabs={{
          ariaLabel: "站点页面",
          activeTab: tab,
          onChange: handleDetailTabChange,
          tabs: SITE_TABS,
        }}
        banners={
          <>
            {frozen && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
              >
                <ConsoleIcon name="archive" size={16} className="shrink-0" />
                项目已归档：站点保持可读，新建及配置修改已冻结。
              </div>
            )}
            {error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
              >
                <span className="min-w-0 flex-1">{error.message}</span>
                {conflict && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void openSite(selected.value.siteId)}
                  >
                    重新加载服务器内容（丢弃本地输入）
                  </Button>
                )}
              </div>
            )}
            {message && (
              <div
                role="status"
                className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
              >
                {message}
              </div>
            )}
          </>
        }
      >
        {tab === "sources" ? (
          <SiteSourcesTab projectId={currentProject.id} site={selected} />
        ) : tab === "access" ? (
          <SiteAccessTab
            site={selected}
            canEdit={canEdit}
            frozen={frozen}
            onSiteUpdated={(updated) => syncSiteUpdate(updated)}
          />
        ) : tab === "entrypoints" ? (
          <SiteEntrypointsTab
            site={selected}
            organizationId={currentProject.orgId}
            canWrite={Boolean(canEdit)}
            frozen={frozen}
            onSiteUpdated={(updated) => syncSiteUpdate(updated)}
            loadLatestSite={() => client.get(selected.value.siteId)}
            onOpenPublicationTab={() => setTab("publications")}
            entrypointService={entrypointService}
            runtimeService={runtimeService}
            distributionService={distributionClient}
            demo={demo}
          />
        ) : tab === "navigation" ? (
          <SiteNavigationTab
            projectId={currentProject.id}
            site={selected}
            canWrite={Boolean(canEdit)}
            frozen={frozen}
            demo={demo}
            service={client}
            distributionService={distributionClient}
          />
        ) : tab === "theme" ? (
          <SiteThemeTab
            site={selected}
            frozen={frozen}
            service={client}
            onSiteUpdated={(updated) => syncSiteUpdate(updated)}
          />
        ) : tab === "preview" ? (
          <SitePreviewTab
            site={selected}
            onOpenAccessTab={() => setTab("access")}
          />
        ) : tab === "publications" ? (
          <SitePublicationTab
            site={selected}
            onSiteUpdated={(updated) => syncSiteUpdate(updated)}
            onOpenAccessTab={() => setTab("access")}
            onOpenEntrypoints={() => setTab("entrypoints")}
          />
        ) : tab === "overview" ? (
          overviewPanel
        ) : (
          settingsPanel
        )}
      </DetailPage>
      {deactivateOpen && (
        <Dialog
          open={deactivateOpen}
          onOpenChange={(open) => {
            if (!busy) setDeactivateOpen(open);
          }}
        >
          <DialogContent
            layout="panel"
            size="lg"
            showCloseButton={!busy}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitleWithHelp help="停用后公开读取立即返回不可用，匿名访客无法再访问本站；历史发布版本、候选制品与编校数据不会被删除，构建与激活能力不受影响。该操作不可撤销，恢复服务需后续合同扩展。">
                停用线上服务
              </DialogTitleWithHelp>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate(async () => {
                  const record = await client.deactivate(
                    selected.value.siteId,
                    deactivateReason,
                    randomId(),
                  );
                  const refreshed = await client.get(selected.value.siteId);
                  setSelected(refreshed);
                  setDraft(structuredClone(refreshed.value.draft));
                  setOwner(refreshed.value.ownerUserId);
                  setContext((c) =>
                    c
                      ? {
                          ...c,
                          sites: c.sites.map((s) =>
                            s.siteId === refreshed.value.siteId
                              ? refreshed.value
                              : s,
                          ),
                        }
                      : c,
                  );
                  setDeactivation(record.value);
                  setDeactivateOpen(false);
                  setMessage(
                    "线上访问服务已停用；历史发布版本记录与编校数据保持不变。",
                  );
                });
              }}
            >
              <DialogBody>
                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-[13px] text-destructive-surface-foreground"
                  >
                    {error.message}
                  </div>
                )}
                <Field orientation="horizontal">
                  <Checkbox
                    id="deactivate-ack"
                    disabled={busy}
                    checked={deactivateAck}
                    onCheckedChange={(checked) =>
                      setDeactivateAck(checked === true)
                    }
                  />
                  <div className="space-y-1">
                    <FieldLabel htmlFor="deactivate-ack">
                      我确认要立即停用该站点的线上访问服务
                    </FieldLabel>
                    <FieldDescription>
                      停用不可撤销；草稿、构建与激活记录保持不变。
                    </FieldDescription>
                  </div>
                </Field>
                <FormField id="deactivate-reason" label="停用原因（可选）">
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      disabled={busy}
                      maxLength={500}
                      value={deactivateReason}
                      onChange={(e) => setDeactivateReason(e.target.value)}
                    />
                  )}
                </FormField>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDeactivateOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={busy || !deactivateAck}
                >
                  {busy ? "停用中…" : "确认停用"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {discardOpen && (
        <ConfirmAction
          open={discardOpen}
          onOpenChange={setDiscardOpen}
          title="放弃未保存的站点设置更改？"
          description="返回列表会丢弃本地未保存的改动；服务器草稿与当前发布版本保持不变。"
          confirmLabel="放弃更改并返回"
          cancelLabel="继续编辑"
          onConfirm={goBackToList}
        />
      )}
      {pendingSettingsSubTab && (
        <ConfirmAction
          open={Boolean(pendingSettingsSubTab)}
          onOpenChange={(open) => {
            if (!open) setPendingSettingsSubTab(null);
          }}
          title="放弃未保存的设置更改？"
          description="切换站点设置页签会重置或离开当前未保存的表单更改。"
          confirmLabel="放弃更改并切换"
          cancelLabel="留在此页签"
          onConfirm={() => {
            const target = pendingSettingsSubTab;
            setPendingSettingsSubTab(null);
            if (!target) return;
            if (settingsSubTab === "draft") {
              setDraft(structuredClone(selected.value.draft));
              setError(null);
              setMessage("");
            } else if (settingsSubTab === "ai") {
              setAiDirty(false);
            } else {
              setDistributionDirty(false);
            }
            setSettingsSubTab(target);
          }}
        />
      )}
      {pendingMainTab && (
        <ConfirmAction
          open={Boolean(pendingMainTab)}
          onOpenChange={(open) => {
            if (!open) setPendingMainTab(null);
          }}
          title="放弃未保存的站点设置更改？"
          description="离开站点设置页签会丢失尚未保存的 AI 或 SEO 与 AI 分发配置修改。"
          confirmLabel="放弃并切换"
          cancelLabel="继续编辑"
          onConfirm={() => {
            const target = pendingMainTab;
            setPendingMainTab(null);
            setAiDirty(false);
            setDistributionDirty(false);
            if (target) setTab(target);
          }}
        />
      )}
    </>
  );
}
