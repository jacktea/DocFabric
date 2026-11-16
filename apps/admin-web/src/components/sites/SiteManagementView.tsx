import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type SiteService,
  type SiteContext,
  type Site,
  type SiteDraft,
  type SiteDeactivation,
} from "../../services/siteService.ts";

import { SiteNavigationTab } from "./SiteNavigationTab.tsx";
import { SiteThemeTab } from "./SiteThemeTab.tsx";
import { SitePreviewTab } from "./SitePreviewTab.tsx";
import { SitePublicationTab } from "./SitePublicationTab.tsx";
import { SiteSourcesTab } from "./SiteSourcesTab.tsx";
import { SiteAccessTab } from "./SiteAccessTab.tsx";
import {
  deactivationRequestEnabled,
  servingBadge,
} from "./siteDeactivation.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { UiSelect } from "../common/Select.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { Icon } from "../common/Icon.tsx";
import {
  ConsoleDetailHeader,
  ConsoleDetailTabs,
  ConsoleStatusBadge,
} from "../common/ConsoleLayout.tsx";

const fieldClass =
  "console-input mt-1 w-full disabled:bg-[var(--console-hover)] disabled:text-slate-500";
const buttonClass = "console-button text-xs";
const primaryClass =
  "console-button console-button-primary text-sm disabled:cursor-not-allowed";
const templates = [
  { id: "help-center", name: "Help Center" },
  { id: "developer-portal", name: "Developer Portal" },
  { id: "internal-knowledge", name: "Internal Knowledge" },
  { id: "partner-portal", name: "Partner Portal" },
  { id: "blank", name: "Blank Site" },
] as const;

export function SiteManagementView({
  currentProject,
  service,
  initialSiteId,
  initialCreateOpen = false,
  initialSiteTab = null,
}: {
  currentProject: Project;
  service?: SiteService;
  initialSiteId?: string | null;
  /** P3-T013 引导串联深链：首开新建对话；仅首次站点打开消费一次。 */
  initialCreateOpen?: boolean;
  initialSiteTab?: string | null;
}) {
  const initial = useMemo(
    () => service ?? new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [service],
  );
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
    [tab, setTab] = useState("overview");
  const [deactivateOpen, setDeactivateOpen] = useState(false),
    [deactivateAck, setDeactivateAck] = useState(false),
    [deactivateReason, setDeactivateReason] = useState(""),
    [deactivation, setDeactivation] = useState<SiteDeactivation | null>(null);
  const seq = useRef(0),
    intent = useRef(crypto.randomUUID());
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
  }, [client, currentProject.id]);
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
      const deepTab = initialSiteTabRef.current;
      initialSiteTabRef.current = null;
      setTab(requestedTab ?? deepTab ?? "overview");
      requestAnimationFrame(() => heading.current?.focus());
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("读取失败"));
    } finally {
      if (n === seq.current) setBusy(false);
    }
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
    setMessage("已保存到站点草稿；当前 Publication 保持不变。");
  };
  const openedInitial = useRef<string | null>(null);
  useEffect(() => {
    if (context && initialSiteId && openedInitial.current !== initialSiteId) {
      openedInitial.current = initialSiteId;
      void openSite(initialSiteId);
    }
  }, [context, initialSiteId, loading]);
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
  const dirty = Boolean(
    selected &&
      draft &&
      JSON.stringify(selected.value.draft) !== JSON.stringify(draft),
  );
  if (loading) return <ViewSkeleton label="正在加载发布站点…" />;
  if (!context)
    return (
      <div className="console-page console-management flex-1 overflow-y-auto">
        <div className="console-container">
          <ViewErrorState
            title="无法打开发布站点"
            error={viewErrorFrom(error ?? new Error("加载失败"))}
            onRetry={() => void load()}
            secondary={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
          />
        </div>
      </div>
    );
  const pins = context.pins.value.siteIds;
  const filtered = context.sites.filter(
    (s) =>
      (!search ||
        `${s.draft.name} ${s.draft.canonicalUrl} ${s.ownerUserId}`
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (access === "all" || s.draft.accessMode === access),
  );
  const handleBackToList = () => {
    if (dirty && !window.confirm("放弃未保存的站点草稿输入？")) return;
    setSelected(null);
    setDraft(null);
    setError(null);
    setMessage("");
    requestAnimationFrame(() => newButton.current?.focus());
  };

  return (
    <main
      className="console-page console-management flex-1 overflow-y-auto"
      aria-label="发布站点管理"
    >
      <div className="console-container">
        {!selected || !draft ? (
          <header className="console-management-header">
            <div>
              <h1
                ref={heading}
                tabIndex={-1}
                className="console-page-title break-words outline-none"
              >
                发布站点
              </h1>
              <p className="console-management-copy">
                管理项目的知识发布渠道、负责人及总览展示。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                ref={newButton}
                className="console-button console-button-primary text-sm"
                disabled={!administrator || frozen || busy}
                onClick={() => {
                  intent.current = crypto.randomUUID();
                  setCreateOpen(true);
                  setError(null);
                }}
              >
                <Icon name="add" size={15} />
                新建站点
              </button>
            </div>
          </header>
        ) : (
          <div className="space-y-4">
            <ConsoleDetailHeader
              projectName={currentProject.name}
              parentLabel="发布站点"
              currentLabel={selected.value.draft.name}
              onBack={handleBackToList}
              backLabel="返回发布站点列表"
              backDisabled={busy}
              icon="public"
              archived={selected.value.lifecycle === "archived"}
              title={selected.value.draft.name}
              headingRef={heading}
              badges={
                <>
                  <ConsoleStatusBadge
                    tone={
                      selected.value.lifecycle === "archived"
                        ? "neutral"
                        : "success"
                    }
                  >
                    {selected.value.lifecycle === "archived"
                      ? "已归档"
                      : "活跃"}
                  </ConsoleStatusBadge>
                  <ConsoleStatusBadge
                    tone={
                      servingBadge(selected.value).tone === "serving"
                        ? "accent"
                        : "danger"
                    }
                  >
                    {servingBadge(selected.value).label}
                  </ConsoleStatusBadge>
                  <ConsoleStatusBadge
                    tone={
                      selected.value.draft.accessMode === "public"
                        ? "info"
                        : "warning"
                    }
                  >
                    {selected.value.draft.accessMode === "public"
                      ? "公开草稿"
                      : "受限草稿"}
                  </ConsoleStatusBadge>
                </>
              }
              description={
                selected.value.draft.description ||
                "独立发布渠道 · 草稿配置与当前 Publication 分离"
              }
              meta={
                <>
                  <span>
                    基础路径：
                    <span className="font-mono text-[var(--console-secondary)]">
                      {selected.value.draft.basePath}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>默认语言：{selected.value.draft.defaultLocale}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    负责人：
                    <span className="font-mono text-[var(--console-secondary)]">
                      {selected.value.ownerUserId}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    当前 Publication：
                    <span className="font-mono text-[var(--console-secondary)]">
                      {selected.value.currentPublicationId ?? "尚无"}
                    </span>
                  </span>
                </>
              }
            />

            <ConsoleDetailTabs
              ariaLabel="站点页面"
              activeTab={tab}
              onChange={setTab}
              tabs={[
                { id: "overview", label: "概览", icon: "space_dashboard" },
                { id: "sources", label: "内容来源", icon: "layers" },
                { id: "navigation", label: "导航", icon: "hub" },
                { id: "theme", label: "主题", icon: "tune" },
                { id: "preview", label: "预览与解析", icon: "menu_book" },
                { id: "publications", label: "发布", icon: "public" },
                { id: "access", label: "访问与鉴权", icon: "shield" },
                { id: "settings", label: "设置", icon: "settings" },
              ]}
            />
          </div>
        )}
        {frozen && (
          <p
            role="status"
            className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
          >
            <Icon name="archive" size={16} className="shrink-0" />
            项目已归档：站点保持可读，新建及配置修改已冻结。
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700"
          >
            <span className="min-w-0 flex-1">{error.message}</span>
            {conflict && selected && (
              <button
                className={`${buttonClass} ml-auto`}
                disabled={busy}
                onClick={() => void openSite(selected.value.siteId)}
              >
                重新加载服务器内容（丢弃本地输入）
              </button>
            )}
          </div>
        )}
        {message && (
          <p
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
          >
            {message}
          </p>
        )}
        {!selected ? (
          <>
            <section
              className="grid grid-cols-2 gap-3 xl:grid-cols-4"
              aria-label="站点摘要"
            >
              {[
                ["全部站点", String(context.sites.length)],
                [
                  "当前 Publication",
                  String(
                    context.sites.filter((s) => s.currentPublicationId !== null)
                      .length,
                  ),
                ],
                ["固定到总览", `${pins.length} / 3`],
                [
                  "公开草稿",
                  String(
                    context.sites.filter((s) => s.draft.accessMode === "public")
                      .length,
                  ),
                ],
              ].map(([label, value]) => (
                <div key={label} className="console-panel p-4">
                  <p className="text-xs text-slate-500">{label}</p>
                  <p className="mt-2 text-xl font-semibold text-slate-900">
                    {value}
                  </p>
                </div>
              ))}
            </section>
            <section className="console-panel space-y-3 p-4">
              <div className="flex flex-wrap gap-3">
                <input
                  aria-label="搜索站点"
                  placeholder="搜索站点名称、地址或负责人…"
                  className="console-input w-full sm:w-auto sm:flex-1 sm:min-w-[220px]"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="w-40">
                  <UiSelect
                    aria-label="访问草稿模式过滤"
                    sizeVariant="md"
                    value={access}
                    onChange={(val) => setAccess(val)}
                    options={[
                      { value: "all", label: "全部访问模式" },
                      { value: "public", label: "公开草稿" },
                      { value: "restricted", label: "受限草稿" },
                    ]}
                  />
                </div>
                <button
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void load()}
                >
                  <Icon name="refresh" size={14} />
                  刷新站点
                </button>
              </div>
              <p className="text-xs text-slate-500">
                最多固定 3 个重点站点。
                {pins.length
                  ? "按固定顺序在项目总览展示。"
                  : "未设置固定项，总览默认展示按站点 ID 排序的前 3 个。"}
              </p>
            </section>
            <section
              className="console-panel overflow-hidden"
              aria-label="全部发布站点"
            >
              {!context.sites.length ? (
                <div className="p-12 text-center">
                  <Icon
                    name="language"
                    size={36}
                    className="mx-auto text-brand-600"
                  />
                  <h2 className="mt-4 font-semibold text-slate-800">
                    还没有发布站点
                  </h2>
                  <p className="mt-2 text-sm text-slate-500">
                    创建统一 Site，使用模板初始化草稿配置。
                  </p>
                </div>
              ) : !filtered.length ? (
                <div className="p-12 text-center text-slate-500">
                  没有匹配的站点
                  <button
                    className="ml-3 text-brand-700"
                    onClick={() => {
                      setSearch("");
                      setAccess("all");
                    }}
                  >
                    清除筛选
                  </button>
                </div>
              ) : (
                <div className="console-management-table">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        {[
                          "站点 / 地址",
                          "草稿访问模式",
                          "当前 Publication",
                          "负责人",
                          "操作",
                        ].map((s) => (
                          <th key={s} className="px-4 py-3 whitespace-nowrap">
                            {s}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((s) => (
                        <tr
                          key={s.siteId}
                          className="border-t border-[var(--console-line)] hover:bg-[var(--console-hover)] transition-colors"
                          data-testid="site-row"
                        >
                          <td className="px-4 py-3.5 min-w-48">
                            <div className="flex items-start gap-3">
                              <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]">
                                <Icon name="public" size={18} />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    className="font-semibold text-[var(--console-ink)] hover:text-[var(--console-accent)] text-left"
                                    disabled={busy}
                                    onClick={() => void openSite(s.siteId)}
                                  >
                                    {s.draft.name}
                                  </button>
                                  {pins.includes(s.siteId) && (
                                    <ConsoleStatusBadge tone="accent">
                                      已固定
                                    </ConsoleStatusBadge>
                                  )}
                                </div>
                                <p className="mt-0.5 break-all text-xs text-[var(--console-muted)]">
                                  {s.draft.canonicalUrl || "未配置规范 URL"}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <ConsoleStatusBadge
                              tone={
                                s.draft.accessMode === "public"
                                  ? "info"
                                  : "warning"
                              }
                            >
                              {s.draft.accessMode === "public"
                                ? "公开 · 草稿"
                                : "受限 · 草稿"}
                            </ConsoleStatusBadge>
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-[var(--console-secondary)]">
                            {s.currentPublicationId ?? "尚无当前 Publication"}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-[var(--console-secondary)]">
                            {s.ownerUserId}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                className="console-button min-h-8 px-2.5 text-xs"
                                disabled={busy}
                                onClick={() => void openSite(s.siteId)}
                              >
                                打开站点
                                <Icon name="arrow_forward" size={12} />
                              </button>
                              <button
                                type="button"
                                className="console-button min-h-8 w-8 p-0 text-[var(--console-muted)]"
                                disabled={busy}
                                title="站点设置"
                                aria-label={`设置站点 ${s.draft.name}`}
                                onClick={() =>
                                  void openSite(s.siteId, "settings")
                                }
                              >
                                <Icon name="settings" size={15} />
                              </button>
                              <button
                                type="button"
                                className="console-button min-h-8 px-2.5 text-xs"
                                aria-label={`${pins.includes(s.siteId) ? "取消固定" : "固定到总览"} ${s.draft.name}`}
                                disabled={
                                  !administrator ||
                                  frozen ||
                                  busy ||
                                  (!pins.includes(s.siteId) && pins.length >= 3)
                                }
                                onClick={() =>
                                  void mutate(async () => {
                                    const result = await client.pin(
                                      currentProject.id,
                                      pins.includes(s.siteId)
                                        ? pins.filter((id) => id !== s.siteId)
                                        : [...pins, s.siteId],
                                      context.pins.etag,
                                    );
                                    setContext((c) =>
                                      c ? { ...c, pins: result } : c,
                                    );
                                    setMessage("总览固定项已保存。");
                                  })
                                }
                              >
                                {pins.includes(s.siteId)
                                  ? "取消固定"
                                  : "固定到总览"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <p className="text-xs text-slate-500">
              快照生成、候选构建、预览、显式激活与历史制品回滚在站点的「发布」页签内完成。
            </p>
          </>
        ) : (
          draft && (
            <>
              {tab === "sources" ? (
                <SiteSourcesTab projectId={currentProject.id} site={selected} />
              ) : tab === "access" ? (
                <SiteAccessTab site={selected} />
              ) : tab === "navigation" ? (
                <SiteNavigationTab
                  projectId={currentProject.id}
                  site={selected}
                />
              ) : tab === "theme" ? (
                <SiteThemeTab site={selected} />
              ) : tab === "preview" ? (
                <SitePreviewTab site={selected} />
              ) : tab === "publications" ? (
                <SitePublicationTab site={selected} />
              ) : tab === "overview" ? (
                <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_18rem]">
                  <section className="console-panel space-y-5 p-6">
                    <div className="rounded-lg border border-brand-200 bg-brand-50 p-4">
                      <h2 className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <Icon
                          name="cloud_done"
                          size={16}
                          className="text-brand-700"
                        />
                        当前 Publication
                      </h2>
                      <p className="mt-2 break-all font-mono text-sm text-slate-700">
                        {selected.value.currentPublicationId ??
                          "尚无当前 Publication"}
                      </p>
                      <p className="mt-2 text-xs text-slate-600">
                        草稿修改与新的批准不会改变当前
                        Publication。需要生成快照、构建候选，并在「发布」页签显式激活。
                      </p>
                    </div>
                    <h2 className="text-sm font-semibold text-slate-800">
                      已保存的站点草稿
                    </h2>
                    <dl className="grid grid-cols-2 gap-4 text-sm">
                      {[
                        ["默认语言", selected.value.draft.defaultLocale],
                        ["基础路径", selected.value.draft.basePath],
                        ["访问模式", selected.value.draft.accessMode],
                        [
                          "产品版本",
                          selected.value.draft.productVersionId ?? "未设置",
                        ],
                        ["主题预设", selected.value.draft.themePreset],
                        ["生命周期", selected.value.lifecycle],
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-xs text-slate-500">{k}</dt>
                          <dd className="mt-1 break-all font-medium text-slate-800">
                            {v}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <button
                      className="console-button console-button-primary text-sm"
                      onClick={() => setTab("settings")}
                    >
                      编辑草稿设置
                    </button>
                  </section>
                  <aside className="space-y-4">
                    <div className="console-panel p-5">
                      <h2 className="text-sm font-semibold text-[var(--console-ink)]">
                        站点负责人
                      </h2>
                      <p className="mt-3 break-all font-mono text-sm text-[var(--console-secondary)]">
                        {selected.value.ownerUserId}
                      </p>
                      <p className="mt-3 text-xs text-[var(--console-muted)]">
                        负责人为同项目成员，可编辑站点草稿并执行构建、激活与回滚。
                      </p>
                    </div>
                    <div className="console-panel p-5 text-xs text-[var(--console-secondary)] leading-relaxed">
                      快照、候选构建、显式激活与发布历史集中在「发布」页签；停用线上服务在「设置」中显式执行。
                    </div>
                  </aside>
                </div>
              ) : (
                <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_18rem]">
                  <section className="console-panel p-5 sm:p-6">
                    <div className="mb-5 rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
                      保存仅写入站点草稿配置，生效需要后续构建并显式激活新的
                      Publication。模板不限制后续配置。
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void mutate(async () =>
                          applySaved(
                            await client.save(
                              selected.value.siteId,
                              draft,
                              selected.etag,
                            ),
                          ),
                        );
                      }}
                    >
                      <fieldset
                        disabled={!canEdit || busy}
                        className="space-y-5"
                      >
                        <label className="block text-sm text-slate-700">
                          站点名称
                          <input
                            required
                            maxLength={200}
                            className={fieldClass}
                            value={draft.name}
                            onChange={(e) => patch("name", e.target.value)}
                          />
                        </label>
                        <label className="block text-sm text-slate-700">
                          站点说明
                          <textarea
                            aria-label="站点说明"
                            rows={3}
                            maxLength={2000}
                            className={fieldClass}
                            value={draft.description}
                            onChange={(e) =>
                              patch("description", e.target.value)
                            }
                          />
                        </label>
                        <div className="grid sm:grid-cols-2 gap-4">
                          <label className="text-sm text-slate-700">
                            基础路径
                            <input
                              required
                              className={fieldClass}
                              value={draft.basePath}
                              onChange={(e) =>
                                patch("basePath", e.target.value)
                              }
                            />
                          </label>
                          <label className="text-sm text-slate-700">
                            规范 URL
                            <input
                              placeholder="https://help.example.com"
                              className={fieldClass}
                              value={draft.canonicalUrl}
                              onChange={(e) =>
                                patch("canonicalUrl", e.target.value)
                              }
                            />
                          </label>
                        </div>
                        <div className="grid sm:grid-cols-2 gap-4">
                          <label className="text-sm text-slate-700">
                            默认语言
                            <input
                              required
                              className={fieldClass}
                              value={draft.defaultLocale}
                              onChange={(e) =>
                                patch("defaultLocale", e.target.value)
                              }
                            />
                          </label>
                          <label className="text-sm text-slate-700">
                            启用语言（逗号分隔）
                            <input
                              required
                              className={fieldClass}
                              value={draft.enabledLocales.join(",")}
                              onChange={(e) =>
                                patch(
                                  "enabledLocales",
                                  e.target.value
                                    .split(",")
                                    .map((s) => s.trim()),
                                )
                              }
                            />
                          </label>
                        </div>
                        <div className="grid sm:grid-cols-2 gap-4">
                          <label className="block text-sm text-[var(--console-secondary)]">
                            缺失语言策略
                            <div className="mt-1">
                              <UiSelect
                                aria-label="缺失语言策略"
                                sizeVariant="md"
                                value={draft.missingLocalePolicy}
                                onChange={(val) => {
                                  patch(
                                    "missingLocalePolicy",
                                    val as SiteDraft["missingLocalePolicy"],
                                  );
                                  if (val === "hide")
                                    patch("fallbackLocale", null);
                                }}
                                options={[
                                  { value: "hide", label: "告警并隐藏" },
                                  { value: "fallback", label: "显式回退" },
                                ]}
                              />
                            </div>
                          </label>
                          <label className="text-sm text-[var(--console-secondary)]">
                            回退语言
                            <input
                              disabled={draft.missingLocalePolicy === "hide"}
                              className={fieldClass}
                              value={draft.fallbackLocale ?? ""}
                              onChange={(e) =>
                                patch("fallbackLocale", e.target.value || null)
                              }
                            />
                          </label>
                        </div>
                        <label className="block text-sm text-[var(--console-secondary)]">
                          产品版本上下文
                          <div className="mt-1">
                            <UiSelect
                              aria-label="产品版本上下文"
                              sizeVariant="md"
                              value={draft.productVersionId ?? ""}
                              onChange={(val) =>
                                patch("productVersionId", val || null)
                              }
                              options={[
                                { value: "", label: "未设置" },
                                ...context.versions.map((v) => ({
                                  value: v.versionId,
                                  label: `${v.key} · ${v.name}${
                                    v.status === "archived" ? "（已归档）" : ""
                                  }`,
                                  disabled: v.status === "archived",
                                })),
                              ]}
                            />
                          </div>
                        </label>
                        <div className="grid sm:grid-cols-2 gap-4">
                          <label className="block text-sm text-[var(--console-secondary)]">
                            访问草稿模式
                            <div className="mt-1">
                              <UiSelect
                                aria-label="访问草稿模式"
                                sizeVariant="md"
                                value={draft.accessMode}
                                onChange={(val) =>
                                  patch(
                                    "accessMode",
                                    val as SiteDraft["accessMode"],
                                  )
                                }
                                options={[
                                  { value: "public", label: "公开" },
                                  { value: "restricted", label: "受限" },
                                ]}
                              />
                            </div>
                          </label>
                          <label className="text-sm text-slate-700">
                            主题初始预设
                            <input
                              required
                              className={fieldClass}
                              value={draft.themePreset}
                              onChange={(e) =>
                                patch("themePreset", e.target.value)
                              }
                            />
                          </label>
                        </div>
                        <p className="text-xs text-slate-500">
                          语言解析与告警在「预览与解析」核对；公开站点包含非
                          Public 内容时的 Audience
                          风险确认在「内容来源」完成；主题令牌在「主题」页签编辑。
                        </p>
                      </fieldset>
                      <div className="mt-6 flex flex-wrap gap-3">
                        <button
                          className={primaryClass}
                          disabled={!canEdit || busy || !dirty || conflict}
                        >
                          保存站点草稿
                        </button>
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={busy || !dirty}
                          onClick={() => {
                            setDraft(structuredClone(selected.value.draft));
                            setError(null);
                          }}
                        >
                          取消更改
                        </button>
                      </div>
                    </form>
                  </section>
                  <aside className="space-y-5">
                    <section
                      className="console-panel p-5"
                      aria-label="站点生命周期与在线状态"
                    >
                      <h2 className="font-semibold text-[var(--console-ink)]">
                        站点生命周期与在线状态
                      </h2>
                      <dl className="mt-4 space-y-3 text-sm">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <dt className="text-slate-500">站点生命周期</dt>
                          <dd className="font-semibold text-slate-800">
                            {selected.value.lifecycle === "active"
                              ? "正常 (Active)"
                              : "已归档 (Archived)"}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <dt className="text-slate-500">线上访问服务</dt>
                          <dd
                            className={
                              servingBadge(selected.value).tone === "serving"
                                ? "font-semibold text-emerald-700"
                                : "font-semibold text-red-700"
                            }
                          >
                            {servingBadge(selected.value).label}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between">
                          <dt className="text-slate-500">归属 Publication</dt>
                          <dd className="font-mono text-xs text-slate-600 break-all">
                            {selected.value.currentPublicationId ??
                              "尚无当前 Publication"}
                          </dd>
                        </div>
                      </dl>
                      <p className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-500">
                        边界说明：停用线上服务仅暂停线上访问，不删除历史
                        Publication 记录；归档站点将冻结后续编辑与发布。
                      </p>
                      {deactivation && (
                        <p
                          role="status"
                          className="mt-3 rounded-lg border border-red-100 bg-red-50 p-2.5 text-xs text-red-700"
                        >
                          已于 {deactivation.deactivatedAt} 由{" "}
                          {deactivation.deactivatedByUserId} 显式停用。
                          {deactivation.reason
                            ? `原因：${deactivation.reason}`
                            : ""}
                          编校、构建与激活记录不受影响；恢复服务需后续合同扩展。
                        </p>
                      )}
                      <button
                        type="button"
                        className="mt-4 w-full rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-40 disabled:cursor-not-allowed"
                        disabled={
                          !deactivationRequestEnabled(
                            selected.value,
                            canEdit,
                            busy,
                          )
                        }
                        onClick={() => {
                          setDeactivateAck(false);
                          setDeactivateReason("");
                          setError(null);
                          setDeactivateOpen(true);
                        }}
                      >
                        停用线上服务…
                      </button>
                    </section>
                    <section className="console-panel p-5">
                      <h2 className="font-semibold text-[var(--console-ink)]">
                        负责人设置
                      </h2>
                      <form
                        className="mt-4 space-y-3"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (dirty) {
                            setError(
                              new Error(
                                "请先保存或取消草稿更改，再调整负责人。",
                              ),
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
                        <label className="block text-xs text-slate-500">
                          负责人 User ID
                          <input
                            required
                            className={fieldClass}
                            value={owner}
                            disabled={!administrator || frozen || busy}
                            onChange={(e) => setOwner(e.target.value)}
                          />
                        </label>
                        <p className="text-xs text-slate-400">
                          由项目管理员指定同项目成员。
                        </p>
                        <button
                          className={buttonClass}
                          disabled={
                            !administrator ||
                            frozen ||
                            busy ||
                            owner === selected.value.ownerUserId ||
                            conflict
                          }
                        >
                          更新负责人
                        </button>
                      </form>
                    </section>
                    <section className="console-panel p-5">
                      <h2 className="text-sm font-semibold text-slate-800">
                        两级保存与生效
                      </h2>
                      <ol className="mt-3 space-y-3 text-sm text-slate-600">
                        <li>1. 保存草稿：仅更新站点配置，不改变线上内容。</li>
                        <li>
                          2.
                          构建与激活：在「发布」页签生成不可变快照、构建候选制品，核对差异后显式激活；构建成功不等于已激活。
                        </li>
                      </ol>
                    </section>
                  </aside>
                </div>
              )}
            </>
          )
        )}
      </div>
      {deactivateOpen && selected && (
        <OverlayDialog
          label="停用线上服务"
          onClose={() => {
            if (!busy) setDeactivateOpen(false);
          }}
        >
          <form
            className="p-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void mutate(async () => {
                const record = await client.deactivate(
                  selected.value.siteId,
                  deactivateReason,
                  crypto.randomUUID(),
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
                  "线上访问服务已停用；历史 Publication 记录与编校数据保持不变。",
                );
              });
            }}
          >
            <h2 className="text-lg font-semibold">停用线上服务</h2>
            <p className="text-xs leading-relaxed text-slate-500">
              停用后公开读取立即返回不可用，匿名访客无法再访问本站；历史
              Publication、候选制品与编校数据不会被删除，构建与激活能力不受影响。该操作不可撤销，恢复服务需后续合同扩展。
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error.message}
              </p>
            )}
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-1"
                disabled={busy}
                checked={deactivateAck}
                onChange={(e) => setDeactivateAck(e.target.checked)}
              />
              我确认要立即停用该站点的线上访问服务
            </label>
            <label className="block text-sm">
              停用原因（可选）
              <input
                className={fieldClass}
                disabled={busy}
                maxLength={500}
                value={deactivateReason}
                onChange={(e) => setDeactivateReason(e.target.value)}
              />
            </label>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => setDeactivateOpen(false)}
              >
                取消
              </button>
              <button
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                disabled={busy || !deactivateAck}
              >
                确认停用
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}
      {createOpen && (
        <OverlayDialog
          label="新建站点"
          onClose={() => {
            if (!busy) setCreateOpen(false);
          }}
        >
          <form
            className="p-6 space-y-4"
            onChange={() => {
              intent.current = crypto.randomUUID();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void mutate(async () => {
                const result = await client.create(
                  currentProject.id,
                  {
                    name: String(f.get("name")),
                    template: String(f.get("template")) as "help-center",
                    ownerUserId: String(f.get("owner")),
                  },
                  intent.current,
                );
                setContext((c) =>
                  c ? { ...c, sites: [...c.sites, result.value] } : c,
                );
                setCreateOpen(false);
                setSelected(result);
                setDraft(structuredClone(result.value.draft));
                setOwner(result.value.ownerUserId);
                setTab("overview");
                requestAnimationFrame(() => heading.current?.focus());
              });
            }}
          >
            <h2 className="text-lg font-semibold">新建站点</h2>
            <p className="text-xs text-slate-500">
              模板只初始化草稿，创建后可自由调整配置。
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error.message}
              </p>
            )}
            <label className="block text-sm">
              站点名称
              <input
                name="name"
                disabled={busy}
                autoFocus
                required
                maxLength={200}
                className={fieldClass}
              />
            </label>
            <div className="block text-sm">
              <label htmlFor="create-site-template" className="block">
                创建模板
              </label>
              <UiSelect
                id="create-site-template"
                name="template"
                defaultValue={templates[0]?.id}
                disabled={busy}
                sizeVariant="md"
                className="mt-1"
                options={templates.map((t) => ({
                  value: t.id,
                  label: t.name,
                }))}
              />
            </div>
            <label className="block text-sm">
              负责人 User ID
              <input
                name="owner"
                disabled={busy}
                required
                defaultValue={context.project.authorization.principalId}
                className={fieldClass}
              />
            </label>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
              <button className={primaryClass} disabled={busy}>
                创建站点
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}
    </main>
  );
}
