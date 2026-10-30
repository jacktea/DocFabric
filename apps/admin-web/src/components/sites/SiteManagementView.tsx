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
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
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
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { Icon } from "../common/Icon.tsx";

const fieldClass =
  "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500";
const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed";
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
  const { connection, connect } = useCoreConnection();
  const initial = useMemo(
    () =>
      service ??
      new HttpSiteService(coreBaseUrl(connection), coreHeaders(connection)),
    [service, connection],
  );
  const [client, setClient] = useState<SiteService>(initial);
  const [context, setContext] = useState<SiteContext | null>(null);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null),
    [message, setMessage] = useState("");
  const [connectOpen, setConnectOpen] = useState(false),
    [createOpen, setCreateOpen] = useState(initialCreateOpen);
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
  const openSite = async (id: string) => {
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
      setTab(deepTab ?? "overview");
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
  const navigate = (route: string) => {
    window.location.hash = `/project/${currentProject.id}/${route}`;
  };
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
      <div className="flex-1">
        <ViewErrorState
          title="无法打开发布站点"
          error={viewErrorFrom(error ?? new Error("加载失败"))}
          onRetry={() => void load()}
          secondary={{
            label: "连接 Core API",
            onClick: () => setConnectOpen(true),
          }}
        />
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={(next) => {
              setConnectOpen(false);
              connect(next);
            }}
          />
        )}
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
  return (
    <main
      className="flex-1 overflow-y-auto bg-slate-50 p-4 lg:p-7"
      aria-label="发布站点管理"
    >
      <div className="mx-auto max-w-7xl space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-2xl font-semibold text-slate-900 outline-none"
            >
              {selected ? selected.value.draft.name : "发布站点"}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {selected
                ? "独立发布渠道 · 草稿配置与当前 Publication 分离"
                : "管理项目的知识发布渠道、负责人及总览展示。"}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              className={buttonClass}
              disabled={busy}
              onClick={() => setConnectOpen(true)}
            >
              连接 Core API
            </button>
            {!selected && (
              <button
                ref={newButton}
                className={primaryClass}
                disabled={!administrator || frozen || busy}
                onClick={() => {
                  intent.current = crypto.randomUUID();
                  setCreateOpen(true);
                  setError(null);
                }}
              >
                ＋ 新建站点
              </button>
            )}
          </div>
        </header>
        {frozen && (
          <p
            role="status"
            className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
          >
            项目已归档：站点保持可读，新建及配置修改已冻结。
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error.message}
            {conflict && selected && (
              <button
                className={`${buttonClass} ml-3`}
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
              className="grid grid-cols-2 xl:grid-cols-4 gap-3"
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
                ["发布能力", "后续任务开放"],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="rounded-xl border border-slate-200 bg-white p-4"
                >
                  <p className="text-xs text-slate-500">{label}</p>
                  <p className="mt-3 text-xl font-semibold text-slate-900">
                    {value}
                  </p>
                </div>
              ))}
            </section>
            <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap gap-3">
                <input
                  aria-label="搜索站点"
                  placeholder="搜索站点名称、地址或负责人…"
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  aria-label="访问草稿模式过滤"
                  className={buttonClass}
                  value={access}
                  onChange={(e) => setAccess(e.target.value)}
                >
                  <option value="all">全部访问模式</option>
                  <option value="public">公开草稿</option>
                  <option value="restricted">受限草稿</option>
                </select>
                <button
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void load()}
                >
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
              className="rounded-xl border border-slate-200 bg-white overflow-hidden"
              aria-label="全部发布站点"
            >
              {!context.sites.length ? (
                <div className="p-12 text-center">
                  <Icon
                    name="language"
                    size={36}
                    className="mx-auto text-brand-500"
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
                    className="ml-3 text-brand-600"
                    onClick={() => {
                      setSearch("");
                      setAccess("all");
                    }}
                  >
                    清除筛选
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-500">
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
                          className="border-t border-slate-100"
                          data-testid="site-row"
                        >
                          <td className="px-4 py-5 min-w-48">
                            <button
                              className="font-semibold text-slate-900 hover:text-brand-600"
                              disabled={busy}
                              onClick={() => void openSite(s.siteId)}
                            >
                              {s.draft.name}
                            </button>
                            {pins.includes(s.siteId) && (
                              <span className="ml-2 rounded bg-brand-50 px-2 py-0.5 text-[10px] text-brand-700">
                                已固定
                              </span>
                            )}
                            <p className="mt-1 text-xs text-slate-400 break-all">
                              {s.draft.canonicalUrl || "未配置规范 URL"}
                            </p>
                          </td>
                          <td className="px-4 py-5 whitespace-nowrap">
                            {s.draft.accessMode === "public" ? "公开" : "受限"}{" "}
                            · 草稿
                          </td>
                          <td className="px-4 py-5 text-xs text-slate-500">
                            {s.currentPublicationId ?? "尚无当前 Publication"}
                          </td>
                          <td className="px-4 py-5 font-mono text-xs">
                            {s.ownerUserId}
                          </td>
                          <td className="px-4 py-5">
                            <div className="flex flex-wrap gap-2">
                              <button
                                className={buttonClass}
                                disabled={busy}
                                onClick={() => void openSite(s.siteId)}
                              >
                                配置
                              </button>
                              <button
                                className={buttonClass}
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
            <p className="text-xs text-slate-400">
              来源解析、构建、预览、激活与回滚将在后续发布任务开放。
            </p>
          </>
        ) : (
          draft && (
            <>
              <button
                className="text-sm text-slate-600 hover:text-brand-600"
                disabled={busy}
                onClick={() => {
                  if (dirty && !window.confirm("放弃未保存的站点草稿输入？"))
                    return;
                  setSelected(null);
                  setDraft(null);
                  setError(null);
                  setMessage("");
                  requestAnimationFrame(() => newButton.current?.focus());
                }}
              >
                ← 返回发布站点列表
              </button>
              <nav
                className="flex flex-wrap gap-1 border-b border-slate-200"
                aria-label="站点页面"
              >
                {[
                  ["overview", "概览"],
                  ["sources", "内容来源"],
                  ["navigation", "导航"],
                  ["theme", "主题"],
                  ["preview", "预览与解析"],
                  ["publications", "发布"],
                  ["access", "访问与鉴权"],
                  ["settings", "设置"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    className={`px-4 py-3 text-sm border-b-2 ${tab === id ? "border-brand-600 text-brand-700 font-semibold" : "border-transparent text-slate-500"}`}
                    aria-current={tab === id ? "page" : undefined}
                    onClick={() => setTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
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
                <div className="grid gap-5 xl:grid-cols-[2fr_1fr]">
                  <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                    <div className="rounded-lg border border-brand-100 bg-brand-50 p-4">
                      <h2 className="font-semibold text-slate-800">
                        当前 Publication
                      </h2>
                      <p className="mt-2 text-sm text-slate-600">
                        {selected.value.currentPublicationId ??
                          "尚无当前 Publication"}
                      </p>
                      <p className="mt-2 text-xs text-slate-500">
                        后续草稿修改不会改变当前
                        Publication。构建、激活与线上服务控制尚未开放。
                      </p>
                    </div>
                    <h2 className="font-semibold text-slate-800">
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
                          <dt className="text-xs text-slate-400">{k}</dt>
                          <dd className="mt-1 text-slate-700 break-all">{v}</dd>
                        </div>
                      ))}
                    </dl>
                    <button
                      className={primaryClass}
                      onClick={() => setTab("settings")}
                    >
                      编辑草稿设置
                    </button>
                  </section>
                  <aside className="space-y-4">
                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <h2 className="font-semibold text-slate-800">
                        站点负责人
                      </h2>
                      <p className="mt-3 text-sm text-slate-600 break-all">
                        {selected.value.ownerUserId}
                      </p>
                      <p className="mt-3 text-xs text-slate-400">
                        负责人为同项目成员，可编辑站点草稿。
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500">
                      内容来源与导航完备度、发布前检查及发布历史将在对应任务完成后提供。
                    </div>
                    <button
                      className={buttonClass}
                      onClick={() => navigate("overview")}
                    >
                      返回项目总览
                    </button>
                  </aside>
                </div>
              ) : (
                <div className="grid gap-5 xl:grid-cols-[2fr_1fr]">
                  <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
                    <div className="mb-5 rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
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
                          <label className="text-sm text-slate-700">
                            缺失语言策略
                            <select
                              aria-label="缺失语言策略"
                              className={fieldClass}
                              value={draft.missingLocalePolicy}
                              onChange={(e) => {
                                patch(
                                  "missingLocalePolicy",
                                  e.target
                                    .value as SiteDraft["missingLocalePolicy"],
                                );
                                if (e.target.value === "hide")
                                  patch("fallbackLocale", null);
                              }}
                            >
                              <option value="hide">告警并隐藏</option>
                              <option value="fallback">显式回退</option>
                            </select>
                          </label>
                          <label className="text-sm text-slate-700">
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
                        <label className="block text-sm text-slate-700">
                          产品版本上下文
                          <select
                            aria-label="产品版本上下文"
                            className={fieldClass}
                            value={draft.productVersionId ?? ""}
                            onChange={(e) =>
                              patch("productVersionId", e.target.value || null)
                            }
                          >
                            <option value="">未设置</option>
                            {context.versions.map((v) => (
                              <option
                                key={v.versionId}
                                value={v.versionId}
                                disabled={v.status === "archived"}
                              >
                                {v.key} · {v.name}
                                {v.status === "archived" ? "（已归档）" : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="grid sm:grid-cols-2 gap-4">
                          <label className="text-sm text-slate-700">
                            访问草稿模式
                            <select
                              aria-label="访问草稿模式"
                              className={fieldClass}
                              value={draft.accessMode}
                              onChange={(e) =>
                                patch(
                                  "accessMode",
                                  e.target.value as SiteDraft["accessMode"],
                                )
                              }
                            >
                              <option value="public">公开</option>
                              <option value="restricted">受限</option>
                            </select>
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
                        <p className="text-xs text-slate-400">
                          语言解析与告警、读者鉴权、Audience
                          风险确认及主题编辑器将在后续任务开放。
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
                      className="rounded-xl border border-slate-200 bg-white p-5"
                      aria-label="站点生命周期与在线状态"
                    >
                      <h2 className="font-semibold text-slate-800">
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
                    <section className="rounded-xl border border-slate-200 bg-white p-5">
                      <h2 className="font-semibold text-slate-800">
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
                    <section className="rounded-xl border border-slate-200 bg-white p-5">
                      <h2 className="font-semibold text-slate-800">
                        两级保存与生效
                      </h2>
                      <ol className="mt-3 space-y-3 text-sm text-slate-500">
                        <li>1. 保存草稿：仅更新站点配置。</li>
                        <li>
                          2. 构建与激活：后续任务开放，生成新 Publication
                          后才可生效。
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
            <label className="block text-sm">
              创建模板
              <select name="template" className={fieldClass} disabled={busy}>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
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
      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            setConnectOpen(false);
            setSelected(null);
            setDraft(null);
            connect(next);
          }}
        />
      )}
    </main>
  );
}
