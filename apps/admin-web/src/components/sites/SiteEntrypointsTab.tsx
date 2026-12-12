import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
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
} from "@docfabric/ui";
import type { Tagged } from "../../services/editorService.ts";
import { DEFAULT_API_BASE_URL } from "../../services/http.ts";
import {
  HttpSiteRuntimeService,
  describeRuntimeHealth,
  type SiteRuntime,
  type SiteRuntimeHealthResult,
  type SiteRuntimeList,
  type SiteRuntimeService,
} from "../../services/siteRuntimeService.ts";
import {
  EMPTY_ENTRYPOINT_DRAFT,
  HttpSiteEntrypointService,
  SiteEntrypointError,
  createEntrypointBody,
  derivePlatformAddress,
  describeSiteEntrypointProblem,
  entrypointDraftErrors,
  entrypointDraftFrom,
  entrypointFieldErrorsFromProblem,
  entrypointLabel,
  entrypointStateLabel,
  exportBuildCommand,
  externalStaticEntrypoint,
  siteSlugError,
  sortSiteEntrypoints,
  type EntrypointDraft,
  type EntrypointDraftErrors,
  type Site,
  type SiteEntrypoint,
  type SiteEntrypointList,
  type SiteEntrypointService,
} from "../../services/siteService.ts";
import type { SiteDistributionService } from "../../services/siteDistributionService.ts";
import { SiteRedirectsSection } from "./SiteRedirectsSection.tsx";
import {
  AsyncState,
  ConfirmAction,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";
import { OpenLiveSiteButton } from "./OpenLiveSiteButton.tsx";

function failureCopy(failure: unknown): string {
  if (failure instanceof SiteEntrypointError)
    return describeSiteEntrypointProblem(
      failure.status,
      failure.problem?.code,
      failure.problem?.errors?.[0]?.pointer,
    );
  return failure instanceof Error
    ? failure.message
    : "无法完成请求，请检查连接后重试。";
}

function createdAtLabel(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

/** Shared 412 recovery: read the latest Site, keep the local draft until the
 * operator explicitly confirms the reload, then restore keyboard focus. */
function ConflictReloadActions({
  enabled,
  loading,
  latestSite,
  onRead,
  onInstall,
  focusAfter,
}: {
  enabled: boolean;
  loading: boolean;
  latestSite: Tagged<Site> | null;
  onRead: () => void;
  onInstall: () => void;
  focusAfter: () => void;
}) {
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={!enabled || loading}
        onClick={onRead}
      >
        {loading ? "读取中…" : "查看最新版本"}
      </Button>
      {latestSite ? (
        <>
          <span className="min-w-0 break-words">
            服务器最新 slug：
            <span className="font-mono">{latestSite.value.slug}</span>
            。本地输入仍保留。
          </span>
          <ConfirmAction
            trigger={
              <Button type="button" variant="outline" size="xs">
                重新载入最新版本（丢弃本地输入）
              </Button>
            }
            title="载入服务器最新站点版本？"
            description="将以服务器最新表示替换当前站点视图，并丢弃本地 slug / 运行时选择；平台地址与历史发布版本不受影响。"
            confirmLabel="确认重载"
            onConfirm={onInstall}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              focusAfter();
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * P3-T024 / P3-T031 / ADR-053 — 「域名与入口」 tab.
 *
 * Since 0.75.0 the platform address is the Site slug's derived projection:
 * one `managed_default` row per Site, migrated in place by a slug rename or
 * `setSiteDefaultRuntime`, always `active + verified`, with no
 * revoke/restore/release/verify lifecycle. This tab previews the derived
 * address before saving, keeps the platform row read-only (copy + set-primary),
 * keeps the full tenant lifecycle for `custom_domain` / `external`, and never
 * rewrites an immutable Publication.
 */
export function SiteEntrypointsTab({
  site,
  organizationId,
  canWrite,
  frozen,
  onSiteUpdated,
  loadLatestSite,
  onOpenPublicationTab,
  entrypointService,
  runtimeService,
  distributionService,
  demo = false,
}: {
  site: Tagged<Site>;
  organizationId: string;
  /** Project administrator or the current site owner, and the project is active. */
  canWrite: boolean;
  frozen: boolean;
  onSiteUpdated?: (updated: Tagged<Site>) => void;
  /** Read the latest Site representation for 412 compare/confirmed reload. */
  loadLatestSite?: () => Promise<Tagged<Site>>;
  onOpenPublicationTab?: () => void;
  entrypointService?: SiteEntrypointService;
  runtimeService?: SiteRuntimeService;
  distributionService?: SiteDistributionService;
  demo?: boolean;
}) {
  const siteId = site.value.siteId;
  const service = useMemo(
    () =>
      entrypointService ?? new HttpSiteEntrypointService(DEFAULT_API_BASE_URL),
    [entrypointService],
  );
  const runtimeApi = useMemo(
    () => runtimeService ?? new HttpSiteRuntimeService(DEFAULT_API_BASE_URL),
    [runtimeService],
  );
  const [list, setList] = useState<SiteEntrypointList | null>(null);
  const [runtimes, setRuntimes] = useState<SiteRuntimeList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const seq = useRef(0);
  const slugInputRef = useRef<HTMLInputElement>(null);
  const addEntryButtonRef = useRef<HTMLButtonElement>(null);
  const switchRuntimeButtonRef = useRef<HTMLButtonElement>(null);

  const savedSlug = site.value.slug ?? "";
  const [slugDraft, setSlugDraft] = useState(savedSlug);
  const [slugSaving, setSlugSaving] = useState(false);
  const [slugError, setSlugError] = useState("");
  const [slugConflict, setSlugConflict] = useState(false);
  const [latestSite, setLatestSite] = useState<Tagged<Site> | null>(null);
  const [latestLoading, setLatestLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<EntrypointDraft>(
    EMPTY_ENTRYPOINT_DRAFT,
  );
  const [createBaseline, setCreateBaseline] = useState<EntrypointDraft>(
    EMPTY_ENTRYPOINT_DRAFT,
  );
  const [createErrors, setCreateErrors] = useState<EntrypointDraftErrors>({});
  const [createError, setCreateError] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createDiscardOpen, setCreateDiscardOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<SiteEntrypoint | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<SiteEntrypoint | null>(
    null,
  );
  const restoreButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const [showReleased, setShowReleased] = useState(false);
  const [releaseTarget, setReleaseTarget] = useState<SiteEntrypoint | null>(
    null,
  );
  const [releaseConfirmInput, setReleaseConfirmInput] = useState("");
  const [releaseError, setReleaseError] = useState("");
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [switchRuntimeId, setSwitchRuntimeId] = useState("");
  const [runtimeSaving, setRuntimeSaving] = useState(false);
  const [runtimeError, setRuntimeError] = useState("");
  const [runtimeConflict, setRuntimeConflict] = useState(false);
  const [auxError, setAuxError] = useState<string | null>(null);
  const [runtimeHealth, setRuntimeHealth] = useState<
    SiteRuntimeHealthResult | "pending" | null
  >(null);
  const writable = canWrite && !frozen;

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError("");
    setAuxError(null);
    try {
      const [nextList, nextRuntimes] = await Promise.all([
        service.list(siteId),
        runtimeApi.list(organizationId).catch((failure: unknown) => {
          setAuxError(optionalLoadFailure(failure, "运行时目录"));
          return null;
        }),
      ]);
      if (n !== seq.current) return;
      setList(nextList);
      setRuntimes(nextRuntimes);
    } catch (failure) {
      if (n === seq.current) {
        setList(null);
        setError(failureCopy(failure));
      }
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [organizationId, runtimeApi, service, siteId]);

  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);

  useEffect(() => {
    setSlugDraft(site.value.slug ?? "");
    setSlugError("");
    setSlugConflict(false);
    setRuntimeError("");
    setRuntimeConflict(false);
    setLatestSite(null);
  }, [siteId, site.value.slug]);

  const activeRuntimes = useMemo(
    () =>
      (runtimes?.items ?? []).filter(
        (runtime): runtime is SiteRuntime => runtime.state === "active",
      ),
    [runtimes],
  );
  const managedRuntimes = useMemo(
    () =>
      activeRuntimes.filter((runtime) => runtime.kind === "managed_multi_site"),
    [activeRuntimes],
  );
  const primary = useMemo(
    () =>
      sortSiteEntrypoints(list?.items ?? []).find(
        (item) => item.state === "active" && item.isPrimary && item.verified,
      ) ?? null,
    [list],
  );
  /** The single non-released derived row; the read model's defaultEntrypoint
   * summary is authoritative, this row is only used for local interactions. */
  const managedEntry = useMemo(
    () =>
      list?.items.find(
        (item) => item.kind === "managed_default" && item.state !== "released",
      ) ?? null,
    [list],
  );
  const defaultRuntimeId =
    site.value.defaultEntrypoint?.runtimeId ??
    managedEntry?.runtimeId ??
    site.value.primaryEntrypoint?.runtimeId ??
    null;
  const defaultRuntime = useMemo(
    () =>
      runtimes?.items.find(
        (runtime) =>
          runtime.runtimeId === defaultRuntimeId &&
          runtime.kind === "managed_multi_site",
      ) ?? null,
    [defaultRuntimeId, runtimes],
  );
  const platformPreview = useMemo(
    () =>
      defaultRuntime ? derivePlatformAddress(defaultRuntime, slugDraft) : null,
    [defaultRuntime, slugDraft],
  );
  const savedPlatformAddress =
    site.value.defaultEntrypoint?.url ??
    (defaultRuntime
      ? (derivePlatformAddress(defaultRuntime, savedSlug)?.url ?? null)
      : null);
  useEffect(() => {
    setSwitchRuntimeId((previous) => {
      if (
        previous &&
        managedRuntimes.some((runtime) => runtime.runtimeId === previous)
      )
        return previous;
      return defaultRuntimeId ?? managedRuntimes[0]?.runtimeId ?? "";
    });
  }, [defaultRuntimeId, managedRuntimes]);

  // Detect a real renderer outage through Core (SSRF-checked, server-side probe)
  // only for an operator who is allowed to trigger it. The warning is
  // non-blocking: the authoritative platform/primary link stays usable.
  useEffect(() => {
    if (!canWrite || !defaultRuntimeId || !defaultRuntime) {
      setRuntimeHealth(null);
      return;
    }
    let live = true;
    setRuntimeHealth("pending");
    void runtimeApi
      .checkHealth(organizationId, defaultRuntimeId)
      .then((result) => {
        if (live) setRuntimeHealth(result);
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setRuntimeHealth(null);
        setAuxError(optionalLoadFailure(failure, "运行时探活"));
      });
    return () => {
      live = false;
    };
  }, [canWrite, defaultRuntime, defaultRuntimeId, organizationId, runtimeApi]);
  const runtimeWarning =
    runtimeHealth !== "pending" && runtimeHealth?.status === "unhealthy"
      ? `Core 运行时探活不可达${
          runtimeHealth.diagnosticCode
            ? `（${runtimeHealth.diagnosticCode}）`
            : ""
        }；站点链接仍可打开，请联系组织管理员检查渲染器。`
      : null;
  const runtimeHealthView = describeRuntimeHealth(runtimeHealth);

  const managedSummary = managedEntry
    ? {
        entrypointId: managedEntry.entrypointId,
        url: managedEntry.url,
        scheme: managedEntry.scheme,
        host: managedEntry.host,
        basePath: managedEntry.basePath,
        kind: managedEntry.kind,
        runtimeId: managedEntry.runtimeId,
        runtimeName: managedEntry.runtimeName,
        runtimeKind: managedEntry.runtimeKind,
        verified: managedEntry.verified,
      }
    : null;
  const liveSite = {
    siteId,
    servingState: site.value.servingState,
    currentPublicationId: site.value.currentPublicationId,
    primaryEntrypoint:
      site.value.primaryEntrypoint ??
      (primary
        ? {
            entrypointId: primary.entrypointId,
            url: primary.url,
            scheme: primary.scheme,
            host: primary.host,
            basePath: primary.basePath,
            kind: primary.kind,
            runtimeId: primary.runtimeId,
            runtimeName: primary.runtimeName,
            runtimeKind: primary.runtimeKind,
            verified: primary.verified,
          }
        : null),
    defaultEntrypoint: site.value.defaultEntrypoint ?? managedSummary,
    servingReady: site.value.servingReady,
  };
  const activeEntries = list
    ? sortSiteEntrypoints(list.items.filter((item) => item.state === "active"))
    : [];
  // Since 0.75.0 the platform address has no lifecycle: the revoked/released
  // history areas only exist for tenant rows (legacy archived managed rows are
  // migration audit data, not UI history).
  const revokedEntries = list
    ? sortSiteEntrypoints(
        list.items.filter(
          (item) => item.state === "revoked" && item.kind !== "managed_default",
        ),
      )
    : [];
  const releasedEntries = list
    ? sortSiteEntrypoints(
        list.items.filter(
          (item) =>
            item.state === "released" && item.kind !== "managed_default",
        ),
      )
    : [];
  const externalEntry = list ? externalStaticEntrypoint(list.items) : null;
  const externalBound =
    externalEntry !== null ||
    primary?.runtimeKind === "external_static" ||
    site.value.primaryEntrypoint?.runtimeKind === "external_static" ||
    defaultRuntime?.kind === "external_static";
  const selectedSwitchRuntime = useMemo(
    () =>
      managedRuntimes.find(
        (runtime) => runtime.runtimeId === switchRuntimeId,
      ) ?? null,
    [managedRuntimes, switchRuntimeId],
  );
  const switchRuntimePreview = useMemo(
    () =>
      selectedSwitchRuntime && switchRuntimeId !== defaultRuntimeId && savedSlug
        ? derivePlatformAddress(selectedSwitchRuntime, savedSlug)
        : null,
    [defaultRuntimeId, savedSlug, selectedSwitchRuntime, switchRuntimeId],
  );

  const refreshAfterMutation = useCallback(async () => {
    await load();
    if (!loadLatestSite) return;
    try {
      onSiteUpdated?.(await loadLatestSite());
    } catch {
      setError("入口已更新，但站点读模型刷新失败；请重新打开站点核对主入口。");
    }
  }, [load, loadLatestSite, onSiteUpdated]);

  async function runEntrypointAction(
    entrypointId: string,
    action: () => Promise<unknown>,
    success: string,
  ) {
    setBusyId(entrypointId);
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(success);
      await refreshAfterMutation();
    } catch (failure) {
      setError(failureCopy(failure));
    } finally {
      setBusyId(null);
    }
  }

  function openRelease(item: SiteEntrypoint) {
    setReleaseTarget(item);
    setReleaseConfirmInput("");
    setReleaseError("");
  }

  function closeRelease() {
    if (releaseBusy) return;
    setReleaseTarget(null);
    setReleaseConfirmInput("");
    setReleaseError("");
  }

  async function confirmRelease() {
    const target = releaseTarget;
    if (!target) return;
    setReleaseBusy(true);
    setReleaseError("");
    setMessage("");
    setError("");
    try {
      await service.release(
        siteId,
        target.entrypointId,
        releaseConfirmInput.trim(),
      );
      setMessage(
        "入口已彻底删除：地址已释放，其他站点可以重新登记；旧链接可能显示新内容。",
      );
      setReleaseTarget(null);
      setReleaseConfirmInput("");
      await refreshAfterMutation();
      addEntryButtonRef.current?.focus();
    } catch (failure) {
      // A 409/422/归档冲突 can mean the row changed elsewhere (another tab
      // released it, archive started). Show the reason in place and refresh the
      // authoritative list without closing the dialog.
      setReleaseError(failureCopy(failure));
      await load();
    } finally {
      setReleaseBusy(false);
    }
  }

  function openCreate(preset: Partial<EntrypointDraft>) {
    const next = entrypointDraftFrom(preset);
    setCreateDraft(next);
    setCreateBaseline(next);
    setCreateErrors({});
    setCreateError("");
    setCreateOpen(true);
  }

  function closeCreate() {
    setCreateOpen(false);
    setCreateError("");
    setCreateErrors({});
    setCreateDiscardOpen(false);
  }

  const createDirty =
    JSON.stringify(createDraft) !== JSON.stringify(createBaseline);

  function requestCreateClose() {
    if (createBusy) return;
    if (createDirty) {
      setCreateDiscardOpen(true);
      return;
    }
    closeCreate();
  }

  async function submitCreate() {
    const invalid = entrypointDraftErrors(createDraft);
    if (Object.keys(invalid).length > 0) {
      setCreateErrors(invalid);
      return;
    }
    setCreateBusy(true);
    setCreateError("");
    try {
      await service.create(siteId, createEntrypointBody(createDraft));
      closeCreate();
      setMessage("访问入口已创建，未验证入口不会成为主入口。");
      await refreshAfterMutation();
    } catch (failure) {
      // 409/412/422 never reset the dialog draft: the operator can fix the
      // host/runtime or revoke a conflicting entry and retry the same form.
      setCreateError(failureCopy(failure));
      if (failure instanceof SiteEntrypointError && failure.status === 422)
        setCreateErrors(entrypointFieldErrorsFromProblem(failure.problem));
    } finally {
      setCreateBusy(false);
    }
  }

  async function saveSlug() {
    const problem = siteSlugError(slugDraft);
    if (problem) {
      setSlugError(problem);
      return;
    }
    setSlugSaving(true);
    setSlugError("");
    setSlugConflict(false);
    setLatestSite(null);
    try {
      const updated = await service.updateSlug(
        siteId,
        slugDraft.trim(),
        site.etag,
      );
      setSlugDraft(updated.value.slug ?? "");
      onSiteUpdated?.(updated);
      setMessage(
        "slug 已更新：平台地址已原地迁移，旧地址立即失效；历史发布版本快照不受影响。",
      );
      await load();
    } catch (failure) {
      if (failure instanceof SiteEntrypointError) {
        setSlugError(failureCopy(failure));
        if (failure.status === 412) setSlugConflict(true);
      } else setSlugError(failureCopy(failure));
    } finally {
      setSlugSaving(false);
    }
  }

  async function switchDefaultRuntime() {
    if (!switchRuntimeId) return;
    setRuntimeSaving(true);
    setRuntimeError("");
    setRuntimeConflict(false);
    setLatestSite(null);
    setMessage("");
    try {
      const updated = await service.setDefaultRuntime(
        siteId,
        switchRuntimeId,
        site.etag,
      );
      onSiteUpdated?.(updated);
      setMessage(
        "默认运行时已切换：平台地址已原地迁移，旧地址立即失效；主入口标记保持不变。",
      );
      await refreshAfterMutation();
    } catch (failure) {
      if (failure instanceof SiteEntrypointError) {
        setRuntimeError(failureCopy(failure));
        if (failure.status === 412) setRuntimeConflict(true);
      } else setRuntimeError(failureCopy(failure));
    } finally {
      setRuntimeSaving(false);
    }
  }

  async function readLatestSite(source: "slug" | "runtime") {
    if (!loadLatestSite) return;
    setLatestLoading(true);
    try {
      setLatestSite(await loadLatestSite());
    } catch (failure) {
      // Keep the conflict panel visible: clearing the error here would also
      // hide the reload actions the operator is using.
      if (source === "slug") setSlugError(failureCopy(failure));
      else setRuntimeError(failureCopy(failure));
    } finally {
      setLatestLoading(false);
    }
  }

  function installLatestSite() {
    if (!latestSite) return;
    onSiteUpdated?.(latestSite);
    setSlugDraft(latestSite.value.slug ?? "");
    setLatestSite(null);
    setSlugConflict(false);
    setSlugError("");
    setRuntimeConflict(false);
    setRuntimeError("");
    setMessage("已载入服务器最新的站点版本。");
    void load();
  }

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  async function copyAddress(value: string, key?: string) {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    const copied = await copyTextToClipboard(value);
    setCopiedTarget(copied ? (key ?? value) : null);
    setCopyAnnouncement(
      copied ? "已复制入口地址" : "无法访问剪贴板，请手动复制",
    );
    if (!copied) {
      setError("无法访问剪贴板，请手动复制。");
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyAnnouncement("");
      setCopiedTarget(null);
      copyTimerRef.current = null;
    }, 2000);
  }

  function toggleCreateField<K extends keyof EntrypointDraft>(
    key: K,
    value: EntrypointDraft[K],
  ) {
    setCreateDraft((current) => ({ ...current, [key]: value }));
    setCreateErrors((current) => ({ ...current, [key]: undefined }));
  }

  return (
    <div className="min-w-0 space-y-3.5">
      {auxError && (
        <AuxiliaryNotice message={auxError} onRetry={() => void load()} />
      )}
      {!writable ? (
        <div className="flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
          <ConsoleIcon name="lock" size={14} className="mt-0.5 shrink-0" />
          <span>
            {frozen
              ? "项目已归档：入口与 slug 改为只读；「访问真实站点」仍可使用既有主入口。"
              : "当前账号可查看并打开已发布的真实站点；修改 slug 与访问入口仅限项目管理员或当前站点负责人。当前为只读视图。"}
          </span>
        </div>
      ) : null}

      <Section
        title="站点 slug 与平台地址"
        description="平台默认地址由运行时路由模式、对外基址与站点 slug 唯一派生；草稿 canonicalUrl 不参与路由。"
      >
        <div className="grid min-w-0 gap-5 xl:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                站点 slug
              </h3>
              <StatusBadge tone="neutral" className="font-mono">
                {savedSlug || "未生成"}
              </StatusBadge>
            </div>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              路径模式为{" "}
              <span className="font-mono">{`{对外基址}/s/{slug}`}</span>
              ；子域名模式为{" "}
              <span className="font-mono">{`{slug}.{运行时主机}`}</span>。
            </p>
            {writable ? (
              <form
                className="mt-3 space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveSlug();
                }}
              >
                <Field>
                  <FieldLabel htmlFor="site-entrypoint-slug">
                    可读 slug
                  </FieldLabel>
                  <div className="flex min-w-0 flex-wrap gap-2">
                    <Input
                      id="site-entrypoint-slug"
                      ref={slugInputRef}
                      className="min-w-0 flex-1 basis-48"
                      value={slugDraft}
                      maxLength={64}
                      disabled={slugSaving}
                      onChange={(event) => {
                        setSlugDraft(event.target.value);
                        setSlugError("");
                        setSlugConflict(false);
                        setLatestSite(null);
                      }}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        slugSaving ||
                        !slugDraft.trim() ||
                        slugDraft.trim() === savedSlug ||
                        slugConflict
                      }
                    >
                      {slugSaving ? "保存中…" : "保存 slug"}
                    </Button>
                    {slugDraft.trim() !== savedSlug ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={slugSaving}
                        onClick={() => {
                          setSlugDraft(savedSlug);
                          setSlugError("");
                          setSlugConflict(false);
                          setLatestSite(null);
                        }}
                      >
                        取消更改
                      </Button>
                    ) : null}
                  </div>
                  <FieldDescription>
                    保存 slug 即迁移平台地址，旧地址立即失效；slug
                    在组织内唯一，地址空间全局唯一（跨组织共享同一渲染器 host
                    时同名 slug 会冲突）。历史不可变发布版本快照不改写。
                  </FieldDescription>
                </Field>
                {slugDraft.trim() !== savedSlug || !managedEntry ? (
                  <div className="min-w-0 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs">
                    <p className="font-medium text-muted-foreground">
                      保存后的平台地址预览
                    </p>
                    {platformPreview ? (
                      <p
                        data-testid="site-platform-address-preview"
                        className="mt-1 break-all font-mono text-foreground"
                      >
                        {platformPreview.url}
                      </p>
                    ) : (
                      <p className="mt-1 break-words text-muted-foreground">
                        {defaultRuntime
                          ? "请输入合法的 slug 以预览派生地址。"
                          : "尚未绑定托管运行时；切换运行时后将自动派生平台地址。"}
                      </p>
                    )}
                    {slugDraft.trim() &&
                    slugDraft.trim() !== savedSlug &&
                    savedPlatformAddress ? (
                      <p className="mt-1 break-all text-warning-surface-foreground">
                        旧地址 {savedPlatformAddress} 将在保存后立即失效。
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {slugError ? (
                  <div
                    role={slugConflict ? "status" : "alert"}
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      slugConflict
                        ? "border-warning-border bg-warning-surface text-warning-surface-foreground"
                        : "border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
                    }`}
                  >
                    <p>{slugError}</p>
                    {slugConflict ? (
                      <ConflictReloadActions
                        enabled={Boolean(loadLatestSite)}
                        loading={latestLoading}
                        latestSite={latestSite}
                        onRead={() => void readLatestSite("slug")}
                        onInstall={installLatestSite}
                        focusAfter={() => slugInputRef.current?.focus()}
                      />
                    ) : null}
                  </div>
                ) : null}
              </form>
            ) : (
              <div className="mt-3 min-w-0 space-y-1">
                <p className="break-all font-mono text-xs text-foreground">
                  {savedSlug || "未生成"}
                </p>
                {savedPlatformAddress ? (
                  <p className="break-all font-mono text-xs text-muted-foreground">
                    {savedPlatformAddress}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="min-w-0 rounded-xl border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                平台默认运行时
              </h3>
              <StatusBadge tone="neutral">
                {defaultRuntime
                  ? defaultRuntime.routingMode === "subdomain"
                    ? "子域名模式"
                    : "路径模式"
                  : (site.value.defaultEntrypoint?.runtimeName ?? "未绑定")}
              </StatusBadge>
            </div>
            {canWrite && defaultRuntime ? (
              <p
                role={runtimeWarning ? "status" : undefined}
                className={`mt-3 rounded-lg px-2.5 py-2 text-xs leading-relaxed ${
                  runtimeWarning
                    ? "border border-warning-border bg-warning-surface text-warning-surface-foreground"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                本会话运行时探活：{runtimeHealthView.label} ·{" "}
                {runtimeHealthView.detail}
              </p>
            ) : null}
            {runtimes === null ? (
              <p className="mt-3 text-xs text-muted-foreground">
                无法读取组织运行时列表；仍可管理现有入口。
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                <Field>
                  <FieldLabel htmlFor="entrypoint-switch-runtime">
                    切换平台默认运行时
                  </FieldLabel>
                  <SelectControl
                    id="entrypoint-switch-runtime"
                    value={switchRuntimeId}
                    onChange={setSwitchRuntimeId}
                    disabled={
                      !writable || runtimeSaving || managedRuntimes.length === 0
                    }
                    options={
                      managedRuntimes.length === 0
                        ? [{ value: "", label: "没有已启用的托管运行时" }]
                        : managedRuntimes.map((runtime) => ({
                            value: runtime.runtimeId,
                            label: `${runtime.name} · ${
                              runtime.routingMode === "subdomain"
                                ? "子域名"
                                : "路径"
                            }`,
                          }))
                    }
                  />
                  <FieldDescription>
                    切换运行时将直接迁移平台地址，旧地址立即失效；主入口标记保持不变。
                  </FieldDescription>
                </Field>
                <Button
                  ref={switchRuntimeButtonRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    !writable ||
                    runtimeSaving ||
                    !switchRuntimeId ||
                    switchRuntimeId === defaultRuntimeId
                  }
                  onClick={() => void switchDefaultRuntime()}
                >
                  <ConsoleIcon name="compare_arrows" size={14} />
                  {runtimeSaving ? "切换中…" : "切换默认运行时"}
                </Button>
                {switchRuntimePreview ? (
                  <p className="break-all rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    切换后平台地址将迁移为{" "}
                    <span className="font-mono text-foreground">
                      {switchRuntimePreview.url}
                    </span>
                  </p>
                ) : !managedEntry ? (
                  <p className="text-[11px] text-muted-foreground">
                    本站点尚无平台默认入口；切换运行时会创建一条并派生地址。
                  </p>
                ) : null}
                {runtimeError ? (
                  <div
                    role={runtimeConflict ? "status" : "alert"}
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      runtimeConflict
                        ? "border-warning-border bg-warning-surface text-warning-surface-foreground"
                        : "border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
                    }`}
                  >
                    <p>{runtimeError}</p>
                    {runtimeConflict ? (
                      <ConflictReloadActions
                        enabled={Boolean(loadLatestSite)}
                        loading={latestLoading}
                        latestSite={latestSite}
                        onRead={() => void readLatestSite("runtime")}
                        onInstall={installLatestSite}
                        focusAfter={() =>
                          switchRuntimeButtonRef.current?.focus()
                        }
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </Section>

      <Section
        title="访问入口"
        description="平台默认入口只读，随 slug 与运行时原地迁移；自定义域名/外部地址支持验证、设主、撤销、还原与彻底删除。"
        actions={
          <>
            <OpenLiveSiteButton
              site={liveSite}
              compact
              size="sm"
              onOpenEntrypoints={writable ? () => openCreate({}) : undefined}
              runtimeWarning={runtimeWarning}
              testId="entrypoints-live-site"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void load()}
            >
              <ConsoleIcon name="refresh" size={14} />
              刷新入口
            </Button>
            <Button
              ref={addEntryButtonRef}
              type="button"
              size="sm"
              disabled={!writable || loading}
              onClick={() => openCreate({})}
            >
              <ConsoleIcon name="add_link" size={15} />
              添加自定义域名/外部地址
            </Button>
          </>
        }
      >
        {!site.value.currentPublicationId && onOpenPublicationTab ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <span>当前站点尚未激活发布快照，入口地址暂不可对外访问。</span>
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0"
              onClick={onOpenPublicationTab}
            >
              前往「发布」激活快照 →
            </Button>
          </div>
        ) : null}
        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在读取访问入口…"
          />
        ) : error && !list ? (
          <div className="space-y-2">
            <div
              role="alert"
              className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-sm text-destructive-surface-foreground"
            >
              {error}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void load()}
            >
              重试加载
            </Button>
          </div>
        ) : !list || list.items.length === 0 ? (
          <AsyncState
            state="empty"
            icon="link"
            title="尚无访问入口"
            description="站点创建时应自动获得默认托管入口；若缺失，请由项目管理员核对运行时配置后重新创建。"
          />
        ) : (
          <div className="min-w-0 space-y-3">
            {error ? (
              <div
                role="alert"
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground"
              >
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setError("")}
                >
                  关闭提示
                </Button>
              </div>
            ) : null}
            {activeEntries.length === 0 ? (
              <p className="rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground">
                当前没有活跃入口，线上地址不可用。请添加入口并验证后设为主入口。
              </p>
            ) : (
              <ul className="min-w-0 space-y-2">
                {activeEntries.map((item) => (
                  <li key={item.entrypointId} className="min-w-0">
                    <article className="min-w-0 rounded-xl border border-border bg-surface p-3 sm:p-4">
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <StatusBadge
                              tone={item.isPrimary ? "success" : "neutral"}
                              dot={item.isPrimary}
                            >
                              {item.isPrimary
                                ? "主入口"
                                : item.kind === "managed_default"
                                  ? "平台地址"
                                  : entrypointLabel(item.kind)}
                            </StatusBadge>
                            {item.kind === "managed_default" ? (
                              <StatusBadge tone="accent">
                                由 slug 派生
                              </StatusBadge>
                            ) : item.isPrimary ? (
                              <StatusBadge tone="accent">
                                {entrypointLabel(item.kind)}
                              </StatusBadge>
                            ) : null}
                            <StatusBadge
                              tone={item.verified ? "success" : "warning"}
                              dot={!item.verified}
                            >
                              {item.verified ? "已验证" : "待验证"}
                            </StatusBadge>
                          </div>
                          <p className="mt-1.5 min-w-0 break-all font-mono text-xs text-foreground">
                            {item.url}
                          </p>
                          <p className="mt-1 break-words text-[11px] text-muted-foreground">
                            {item.kind === "managed_default"
                              ? `绑定 ${item.runtimeName ?? "未绑定运行时"} · 随 slug 与运行时自动迁移`
                              : `${item.runtimeName ?? "历史 CLI 入口（无绑定运行时）"} · 创建于 ${createdAtLabel(item.createdAt)}${
                                  item.verifiedAt
                                    ? ` · 验证于 ${createdAtLabel(item.verifiedAt)}`
                                    : ""
                                }`}
                          </p>
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={`复制入口地址 ${item.url}`}
                            className={
                              copiedTarget === item.entrypointId
                                ? "text-success-surface-foreground"
                                : undefined
                            }
                            onClick={() =>
                              void copyAddress(item.url, item.entrypointId)
                            }
                          >
                            <ConsoleIcon
                              name={
                                copiedTarget === item.entrypointId
                                  ? "check"
                                  : "content_copy"
                              }
                              size={13}
                            />
                            {copiedTarget === item.entrypointId
                              ? "已复制"
                              : "复制"}
                          </Button>
                          {writable &&
                          item.kind !== "managed_default" &&
                          !item.verified ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busyId === item.entrypointId}
                                onClick={() =>
                                  void runEntrypointAction(
                                    item.entrypointId,
                                    () =>
                                      service.verify(
                                        siteId,
                                        item.entrypointId,
                                        "http_challenge",
                                      ),
                                    "入口 HTTP 校验通过，已标记为已验证。",
                                  )
                                }
                              >
                                HTTP 校验
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busyId === item.entrypointId}
                                onClick={() =>
                                  void runEntrypointAction(
                                    item.entrypointId,
                                    () =>
                                      service.verify(
                                        siteId,
                                        item.entrypointId,
                                        "manual_attest",
                                      ),
                                    "已由管理员显式确认该入口。",
                                  )
                                }
                              >
                                管理员确认
                              </Button>
                            </>
                          ) : null}
                          {writable && item.verified && !item.isPrimary ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={busyId === item.entrypointId}
                              onClick={() =>
                                void runEntrypointAction(
                                  item.entrypointId,
                                  () =>
                                    service.setPrimary(
                                      siteId,
                                      item.entrypointId,
                                    ),
                                  "已切换唯一主入口。",
                                )
                              }
                            >
                              设为主入口
                            </Button>
                          ) : null}
                          {writable && item.kind !== "managed_default" ? (
                            <Button
                              type="button"
                              variant="destructive"
                              size="xs"
                              disabled={busyId === item.entrypointId}
                              onClick={() => setRevokeTarget(item)}
                            >
                              撤销…
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}

            {revokedEntries.length > 0 ? (
              <div className="min-w-0 space-y-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-expanded={showRevoked}
                  aria-controls="entrypoint-revoked-history"
                  onClick={() => setShowRevoked((value) => !value)}
                >
                  <ConsoleIcon
                    name={showRevoked ? "expand_less" : "expand_more"}
                    size={14}
                  />
                  {showRevoked ? "收起已撤销历史" : "查看已撤销历史"}（
                  {revokedEntries.length}）
                </Button>
                {showRevoked ? (
                  <ul
                    id="entrypoint-revoked-history"
                    className="min-w-0 space-y-2"
                  >
                    {revokedEntries.map((item) => (
                      <li
                        key={item.entrypointId}
                        className="min-w-0 rounded-xl border border-border bg-muted/40 p-3 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <StatusBadge tone="neutral">已撤销</StatusBadge>
                            <StatusBadge tone="neutral" className="font-mono">
                              {entrypointLabel(item.kind)}
                            </StatusBadge>
                          </div>
                          {writable ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busyId === item.entrypointId}
                                ref={(node) => {
                                  if (node)
                                    restoreButtonRefs.current.set(
                                      item.entrypointId,
                                      node,
                                    );
                                  else
                                    restoreButtonRefs.current.delete(
                                      item.entrypointId,
                                    );
                                }}
                                onClick={() => setRestoreTarget(item)}
                              >
                                <ConsoleIcon name="restore" size={13} />
                                还原…
                              </Button>
                              <Button
                                type="button"
                                variant="destructive"
                                size="xs"
                                disabled={busyId === item.entrypointId}
                                onClick={() => openRelease(item)}
                              >
                                <ConsoleIcon name="delete" size={13} />
                                彻底删除…
                              </Button>
                            </div>
                          ) : null}
                        </div>
                        <p className="mt-1 min-w-0 break-all font-mono text-secondary-foreground">
                          {item.url}
                        </p>
                        <p className="mt-1 break-words text-muted-foreground">
                          {item.revokedAt
                            ? `撤销于 ${createdAtLabel(item.revokedAt)}`
                            : "已撤销"}{" "}
                          ·
                          其他站点不能绑定该域名与路径；可还原到本站点（还原后为待验证，需重新验证后才出流量），或彻底删除以释放地址。
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {releasedEntries.length > 0 ? (
              <div className="min-w-0 space-y-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-expanded={showReleased}
                  aria-controls="entrypoint-released-history"
                  onClick={() => setShowReleased((value) => !value)}
                >
                  <ConsoleIcon
                    name={showReleased ? "expand_less" : "expand_more"}
                    size={14}
                  />
                  {showReleased ? "收起已释放" : "查看已释放（不可恢复）"}（
                  {releasedEntries.length}）
                </Button>
                {showReleased ? (
                  <ul
                    id="entrypoint-released-history"
                    className="min-w-0 space-y-2"
                  >
                    {releasedEntries.map((item) => (
                      <li
                        key={item.entrypointId}
                        className="min-w-0 rounded-xl border border-border bg-muted/40 p-3 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <StatusBadge tone="neutral">已释放</StatusBadge>
                          <StatusBadge tone="neutral" className="font-mono">
                            {entrypointLabel(item.kind)}
                          </StatusBadge>
                        </div>
                        <p className="mt-1 min-w-0 break-all font-mono text-secondary-foreground">
                          {item.url}
                        </p>
                        <p className="mt-1 break-words text-muted-foreground">
                          {item.releasedAt
                            ? `释放于 ${createdAtLabel(item.releasedAt)}`
                            : "已释放"}{" "}
                          ·
                          该地址已释放，可被其他站点绑定；入口不可恢复，旧链接可能显示新内容。
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {message ? (
          <div
            role="status"
            className="mt-3 rounded-xl border border-success-border bg-success-surface px-3 py-2 text-xs text-success-surface-foreground"
          >
            {message}
          </div>
        ) : null}
      </Section>

      {externalBound ? (
        <Section
          title="外部静态导出指引"
          description="当前站点绑定了外部静态运行时：使用导出的纯静态目录部署到 CDN/对象存储。"
        >
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <div className="min-w-0 rounded-xl border border-info-border bg-info-surface p-3 text-xs text-info-surface-foreground">
              <p>
                当前激活快照：
                <span className="font-semibold">
                  {site.value.currentSnapshotNo
                    ? `#${site.value.currentSnapshotNo}`
                    : "尚无激活快照"}
                </span>
              </p>
              <p className="mt-1 break-words">
                绑定运行时：
                {primary?.runtimeName ??
                  site.value.primaryEntrypoint?.runtimeName ??
                  "外部静态运行时"}
              </p>
              <p className="mt-2">
                导出后请把静态目录部署到外部托管，并在上方为对应外部地址创建{" "}
                <span className="font-medium">外部静态</span> 入口且设为主入口。
              </p>
            </div>
            <div className="min-w-0">
              <pre
                tabIndex={0}
                aria-label="外部静态导出命令"
                className="max-h-40 overflow-x-auto rounded-xl bg-foreground p-3 text-[11px] leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
              >
                {exportBuildCommand(siteId)}
              </pre>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={
                  copiedTarget === "export-command"
                    ? "mt-2 text-success-surface-foreground"
                    : "mt-2"
                }
                onClick={() =>
                  void copyAddress(exportBuildCommand(siteId), "export-command")
                }
              >
                <ConsoleIcon
                  name={
                    copiedTarget === "export-command" ? "check" : "content_copy"
                  }
                  size={14}
                />
                {copiedTarget === "export-command" ? "已复制" : "复制导出命令"}
              </Button>
            </div>
          </div>
        </Section>
      ) : null}

      <SiteRedirectsSection
        site={site}
        canWrite={canWrite}
        frozen={frozen}
        service={distributionService}
        demo={demo}
      />

      <span role="status" aria-live="polite" className="sr-only">
        {copyAnnouncement}
      </span>

      {createOpen ? (
        <Dialog
          open={createOpen}
          onOpenChange={(open) => {
            if (!open) requestCreateClose();
          }}
        >
          <DialogContent
            layout="panel"
            size="lg"
            showCloseButton={!createBusy}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitleWithHelp help="自定义域名或外部静态地址在验证前不会成为主入口；已被本站点撤销的入口请用「还原」，其他站点占用的域名与路径不能复用。平台地址由 slug 与运行时派生，不在此处创建。">
                添加访问入口
              </DialogTitleWithHelp>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreate();
              }}
            >
              <DialogBody className="space-y-4 overflow-x-hidden">
                {createError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-[13px] text-destructive-surface-foreground"
                  >
                    {createError}
                  </div>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="entrypoint-kind">入口类型</FieldLabel>
                  <SelectControl
                    id="entrypoint-kind"
                    value={createDraft.kind}
                    onChange={(value) =>
                      toggleCreateField(
                        "kind",
                        value as EntrypointDraft["kind"],
                      )
                    }
                    disabled={createBusy}
                    options={[
                      { value: "custom_domain", label: "自定义域名" },
                      { value: "external", label: "外部静态地址" },
                    ]}
                  />
                  <FieldDescription>
                    平台默认入口由 slug
                    与运行时派生，在右侧运行时卡片中切换；此处只登记组织自有的自定义域名或外部静态地址，验证后才可设为主入口。
                  </FieldDescription>
                </Field>
                <>
                  <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="entrypoint-scheme">协议</FieldLabel>
                      <SelectControl
                        id="entrypoint-scheme"
                        value={createDraft.scheme}
                        onChange={(value) =>
                          toggleCreateField(
                            "scheme",
                            value as EntrypointDraft["scheme"],
                          )
                        }
                        disabled={createBusy}
                        options={[
                          { value: "https", label: "https" },
                          { value: "http", label: "http（本地开发）" },
                        ]}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="entrypoint-runtime-optional">
                        绑定运行时（可选）
                      </FieldLabel>
                      <SelectControl
                        id="entrypoint-runtime-optional"
                        value={createDraft.runtimeId}
                        onChange={(value) =>
                          toggleCreateField("runtimeId", value)
                        }
                        disabled={createBusy}
                        options={[
                          { value: "", label: "不绑定运行时" },
                          ...activeRuntimes.map((runtime) => ({
                            value: runtime.runtimeId,
                            label: runtime.name,
                          })),
                        ]}
                      />
                    </Field>
                  </div>
                  <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="entrypoint-host">
                        域名 / 主机
                      </FieldLabel>
                      <Input
                        id="entrypoint-host"
                        value={createDraft.host}
                        maxLength={255}
                        disabled={createBusy}
                        placeholder="help.example.com"
                        onChange={(event) =>
                          toggleCreateField("host", event.target.value)
                        }
                      />
                      {createErrors.host ? (
                        <p className="mt-1 text-xs text-destructive">
                          {createErrors.host}
                        </p>
                      ) : null}
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="entrypoint-base-path">
                        挂载路径
                      </FieldLabel>
                      <Input
                        id="entrypoint-base-path"
                        value={createDraft.basePath}
                        maxLength={200}
                        disabled={createBusy}
                        placeholder="/docs 或留空"
                        onChange={(event) =>
                          toggleCreateField("basePath", event.target.value)
                        }
                      />
                      {createErrors.basePath ? (
                        <p className="mt-1 text-xs text-destructive">
                          {createErrors.basePath}
                        </p>
                      ) : null}
                    </Field>
                  </div>
                </>
                <Field orientation="horizontal">
                  <Checkbox
                    id="entrypoint-set-primary"
                    checked={createDraft.setAsPrimary}
                    disabled={createBusy}
                    onCheckedChange={(checked) =>
                      toggleCreateField("setAsPrimary", checked === true)
                    }
                  />
                  <div className="space-y-1">
                    <FieldLabel htmlFor="entrypoint-set-primary">
                      创建后设为主入口
                    </FieldLabel>
                    <FieldDescription>
                      只有已验证入口可成为唯一主入口；未验证的自定义域名会被拒绝（409）。
                    </FieldDescription>
                  </div>
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={createBusy}
                  onClick={requestCreateClose}
                >
                  取消
                </Button>
                <Button type="submit" disabled={createBusy}>
                  {createBusy ? "提交中…" : "创建入口"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {createDiscardOpen ? (
        <ConfirmAction
          open={createDiscardOpen}
          onOpenChange={setCreateDiscardOpen}
          title="放弃未保存的入口输入？"
          description="关闭对话框会丢弃本次填写的域名、路径与运行时选择；已保存入口与线上站点不受影响。"
          confirmLabel="放弃输入并关闭"
          onConfirm={closeCreate}
        />
      ) : null}

      {revokeTarget ? (
        <ConfirmAction
          open={Boolean(revokeTarget)}
          onOpenChange={(open) => {
            if (!open) setRevokeTarget(null);
          }}
          title="撤销此访问入口？"
          description="撤销后该入口立即失效并保留占位：其他站点不能绑定该域名与路径；本站点可在「已撤销历史」中还原。自定义域名/外部地址还原后需重新验证才出流量。历史不可变发布版本不受影响。"
          details={
            <div className="min-w-0 space-y-1">
              <p className="min-w-0 break-all font-mono">{revokeTarget.url}</p>
              <p>
                {entrypointLabel(revokeTarget.kind)} ·{" "}
                {entrypointStateLabel(revokeTarget)}
              </p>
            </div>
          }
          confirmLabel="确认撤销"
          confirming={busyId === revokeTarget.entrypointId}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            addEntryButtonRef.current?.focus();
          }}
          onConfirm={async () => {
            const target = revokeTarget;
            await runEntrypointAction(
              target.entrypointId,
              () => service.revoke(siteId, target.entrypointId),
              "入口已撤销；其他站点不能绑定该域名与路径，本站点可在「已撤销历史」中还原。",
            );
            setRevokeTarget(null);
          }}
        />
      ) : null}

      {restoreTarget ? (
        <ConfirmAction
          open={Boolean(restoreTarget)}
          onOpenChange={(open) => {
            if (!open) setRestoreTarget(null);
          }}
          title="还原此访问入口？"
          description="自定义域名/外部地址会回到「待验证」：验证通过前不参与解析、不出流量，未验证前也不能设为主入口。平台地址由 slug 派生，不存在还原动作。"
          details={
            <div className="min-w-0 space-y-1">
              <p className="min-w-0 break-all font-mono">{restoreTarget.url}</p>
              <p>
                {entrypointLabel(restoreTarget.kind)} ·{" "}
                {entrypointStateLabel(restoreTarget)}
              </p>
            </div>
          }
          confirmLabel="确认还原"
          confirmVariant="default"
          confirming={busyId === restoreTarget.entrypointId}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = restoreTarget
              ? restoreButtonRefs.current.get(restoreTarget.entrypointId)
              : null;
            (trigger ?? addEntryButtonRef.current)?.focus();
          }}
          onConfirm={async () => {
            const target = restoreTarget;
            await runEntrypointAction(
              target.entrypointId,
              () => service.restore(siteId, target.entrypointId),
              target.kind === "managed_default"
                ? "默认托管入口已还原并恢复服务；未自动设为主入口。"
                : "入口已还原为待验证：请在活跃入口列表中完成验证，验证通过前不出流量。",
            );
            setRestoreTarget(null);
          }}
        />
      ) : null}

      {releaseTarget ? (
        <Dialog
          open={Boolean(releaseTarget)}
          onOpenChange={(open) => {
            if (!open) closeRelease();
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!releaseBusy}
            aria-describedby={undefined}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitleWithHelp help="这是不可恢复的终态操作：释放后其他站点可以登记该地址，旧链接或书签可能显示新内容。">
                彻底删除并释放此地址？
              </DialogTitleWithHelp>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              onSubmit={(event) => {
                event.preventDefault();
                void confirmRelease();
              }}
            >
              <DialogBody className="space-y-4 overflow-x-hidden">
                {releaseError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-[13px] text-destructive-surface-foreground"
                  >
                    {releaseError}
                  </div>
                ) : null}
                <div className="rounded-xl border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground">
                  历史审计行保留，但入口不可还原、撤销或重新验证；如需再次使用该地址，只能重新登记。
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">
                    要释放的地址（host + 挂载路径）
                  </p>
                  <p className="mt-1 min-w-0 break-all font-mono text-sm">
                    {releaseTarget.host}
                    {releaseTarget.basePath}
                  </p>
                  <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                    {releaseTarget.url}
                  </p>
                </div>
                <Field>
                  <FieldLabel htmlFor="entrypoint-release-confirm">
                    输入 {releaseTarget.host}
                    {releaseTarget.basePath} 以确认
                  </FieldLabel>
                  <Input
                    id="entrypoint-release-confirm"
                    autoFocus
                    value={releaseConfirmInput}
                    disabled={releaseBusy}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setReleaseConfirmInput(event.target.value)
                    }
                    aria-invalid={
                      releaseConfirmInput.length > 0 &&
                      releaseConfirmInput.trim() !==
                        releaseTarget.host + releaseTarget.basePath
                    }
                  />
                  <FieldDescription>
                    必须与服务端登记的地址完全一致（不含协议）。释放不设冷静期，旧链接风险由登记方自行承担。
                  </FieldDescription>
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={releaseBusy}
                  onClick={closeRelease}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={
                    releaseBusy ||
                    releaseConfirmInput.trim() !==
                      releaseTarget.host + releaseTarget.basePath
                  }
                >
                  {releaseBusy ? "处理中…" : "彻底删除并释放地址"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {primary ? <p className="sr-only">当前主入口：{primary.url}</p> : null}
    </div>
  );
}
