import { randomId } from "../../utils/randomId.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { mapWithConcurrency } from "../../utils/concurrency.ts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteAudienceRisk,
  type SitePreview,
  type SiteRequestError,
  type PublicationBuild,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { createDrawingService } from "../../services/drawingService.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { PublicationReferenceDiagnostics } from "./PublicationReferenceDiagnostics.tsx";
import { PreviewReader } from "./PreviewReader.tsx";
import { InlineAudienceRiskBlock } from "./SiteAccessTab.tsx";
import {
  coverageFromFlagged,
  hasAudienceRiskIssue,
  riskState,
} from "./siteAccess.ts";
import {
  previewFaqs,
  previewManifest,
  previewResourceDataUrl,
  staleReasonLabels,
  svgTextToDataUrl,
} from "./sitePreview.ts";
import {
  formatBuildPrefix,
  formatSnapshotPrefix,
  issueLabel,
  summaryRows,
} from "./sitePublications.ts";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from "@docfabric/ui";
import {
  AsyncState,
  CopyableId,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";

function readStoredPreviewId(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    // Storage can be blocked by privacy settings; a missing tab id only
    // means the preview deep link is not remembered across reloads.
    return null;
  }
}

function storePreviewId(key: string, previewId: string): void {
  try {
    window.sessionStorage.setItem(key, previewId);
  } catch {
    // Best-effort persistence; the loaded preview remains usable in memory.
  }
}

export function SitePreviewTab({
  site,
  onOpenAccessTab,
}: {
  site: Tagged<Site>;
  onOpenAccessTab?: () => void;
}) {
  // Remount before rendering a different identity/Site, so previous read-only
  // content cannot flash while the next admission request is pending.
  const auth = useAuth();
  const session = useMemo(
    () => randomId(),
    [
      site.value.siteId,
      auth.session?.principalId,
      auth.session?.organizationId,
    ],
  );
  return (
    <SitePreviewSession
      key={session}
      site={site}
      onOpenAccessTab={onOpenAccessTab}
    />
  );
}

function SitePreviewSession({
  site,
  onOpenAccessTab,
}: {
  site: Tagged<Site>;
  onOpenAccessTab?: () => void;
}) {
  const auth = useAuth();
  const client = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
  );
  const id = site.value.siteId;
  const projectId = site.value.projectId;
  const hrefFor = useCallback(
    (previewId: string, route = "") =>
      `#/project/${encodeURIComponent(projectId)}/sites?${new URLSearchParams({
        siteId: id,
        siteTab: "preview",
        previewId,
        ...(route && { previewRoute: route }),
      })}`,
    [id, projectId],
  );
  const storageKey =
    "docfabric-preview-" +
    (auth.session?.principalId ?? "anonymous") +
    "-" +
    id;
  const [preview, setPreview] = useState<SitePreview | null>(null);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [verified, setVerified] = useState(false);
  const [error, setError] = useState<SiteRequestError | null>(null);
  const [build, setBuild] = useState<PublicationBuild | null>(null);
  const [locale, setLocale] = useState("");
  const [route, setRoute] = useState("");
  const [mobile, setMobile] = useState(false);
  const [resources, setResources] = useState<Record<string, string>>({});
  const [resourceError, setResourceError] = useState(false);
  const [riskDialogOpen, setRiskDialogOpen] = useState(false);
  const [pendingRisk, setPendingRisk] = useState<SiteAudienceRisk | null>(null);
  const [riskLoading, setRiskLoading] = useState(false);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const seq = useRef(0),
    riskSeq = useRef(0),
    creating = useRef(false),
    previewKey = useRef<string | null>(null),
    riskConfirmKey = useRef<string | null>(null),
    buildKey = useRef<string | null>(null);
  const administrator = site.value.authorization.role === "administrator";
  const refresh = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<SitePreview | null>(null);
  const rejectedCandidate = useRef(false);
  const verifiedRef = useRef(false);
  const accept = useCallback(
    (value: SitePreview) => {
      previewRef.current = value;
      verifiedRef.current = true;
      setPreview(value);
      setVerified(true);
      setError(null);
      storePreviewId(storageKey, value.previewId);
    },
    [storageKey],
  );
  const fail = useCallback((e: unknown) => {
    const err =
      e instanceof Error
        ? (e as SiteRequestError)
        : (new Error("预览暂不可用") as SiteRequestError);
    verifiedRef.current = false;
    setError(err);
    setVerified(false);
    if (err.referenceProblem) rejectedCandidate.current = true;
    if ([401, 403, 404].includes(err.status ?? 0)) {
      setPreview(null);
      previewRef.current = null;
      setResources({});
    }
  }, []);
  const check = useCallback(
    async (signal?: AbortSignal) => {
      const current = previewRef.current;
      if (!current || creating.current) return;
      const n = ++seq.current;
      try {
        const r = await client.preview(id, current.previewId, signal);
        if (signal?.aborted || n !== seq.current) return;
        if (rejectedCandidate.current) {
          previewRef.current = r.value;
          setPreview(r.value);
        } else accept(r.value);
      } catch (e) {
        if (!signal?.aborted && n === seq.current) fail(e);
      }
    },
    [client, id, accept, fail],
  );
  useEffect(() => {
    const n = ++seq.current;
    setPreview(null);
    previewRef.current = null;
    verifiedRef.current = false;
    setVerified(false);
    setError(null);
    setBuild(null);
    setResources({});
    setLoading(true);
    creating.current = false;
    setBusy(false);
    previewKey.current = null;
    buildKey.current = null;
    const params = new URLSearchParams(window.location.hash.split("?")[1]);
    const requested =
      params.get("siteId") === id ? params.get("previewId") : null;
    const saved = requested ?? readStoredPreviewId(storageKey);
    if (saved)
      void client
        .preview(id, saved)
        .then((r) => {
          if (n === seq.current) accept(r.value);
        })
        .catch((e) => {
          if (n === seq.current) fail(e);
        })
        .finally(() => {
          if (n === seq.current) setLoading(false);
        });
    else setLoading(false);
    return () => {
      seq.current++;
    };
  }, [client, id, storageKey, accept, fail]);
  // Revalidate only while a saved preview has not been verified yet. Once
  // `accept()` settles the preview, the permanent 5s interval is gone; focus
  // and visibility changes still perform one deferred revalidation.
  useEffect(() => {
    if (!preview || verified) return;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 5000,
      maxDelayMs: 5000,
      maxConsecutiveErrors: 5,
      maxAttempts: 5,
      poll: async () => {
        await check(controller.signal);
        return !verifiedRef.current;
      },
      onError: (e) => {
        if (!controller.signal.aborted) {
          setError(e instanceof Error ? (e as SiteRequestError) : null);
        }
      },
    });
    return () => {
      controller.abort();
      seq.current++;
      stop();
    };
  }, [preview, verified, check]);
  useEffect(() => {
    let scheduled = 0;
    const controller = new AbortController();
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      // focus and visibilitychange often fire together; coalesce into one
      // revalidation and avoid a duplicate preview read.
      window.clearTimeout(scheduled);
      scheduled = window.setTimeout(() => void check(controller.signal), 250);
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearTimeout(scheduled);
      controller.abort();
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [check]);
  const previewId = preview?.previewId;
  useEffect(() => {
    setResources({});
    setResourceError(false);
    if (!previewId || !previewRef.current) return;
    let active = true;
    const controller = new AbortController();
    const manifest = previewManifest(previewRef.current);
    const assets = manifest.assets;
    const drawings = manifest.drawings ?? [];
    const drawingService = createDrawingService(false);
    const tasks: Array<() => Promise<readonly [string, string]>> = [
      ...assets.map((asset) => async () => {
        const result = await client.previewAsset(
          id,
          previewId,
          asset.assetId,
          controller.signal,
        );
        // Rendering uses only verified bytes of the exact resource set.
        const v = result.value;
        if (
          v.version !== asset.version ||
          v.sha256 !== asset.resource.sha256 ||
          v.mediaType !== asset.resource.mediaType
        )
          throw new Error("素材不匹配");
        // The exact verified bytes render inside an <img>; SVG stays inert in
        // that image context, while every non-image type stays a fixed
        // downloadable resource.
        return [
          asset.assetId,
          previewResourceDataUrl(v.mediaType, v.content),
        ] as const;
      }),
      ...drawings.map((drawing) => async () => {
        if (drawing.resource.mediaType !== "image/svg+xml") {
          throw new Error("画板资源类型不匹配");
        }
        const svgText = await drawingService.getRevisionSvgText(
          projectId,
          drawing.drawingId,
          drawing.version,
          controller.signal,
        );
        return [
          `drawing:${drawing.drawingId}:${drawing.version}`,
          svgTextToDataUrl(svgText),
        ] as const;
      }),
    ];
    void mapWithConcurrency(tasks, 4, (task) => task(), controller.signal)
      .then((entries) => {
        if (active) setResources(Object.fromEntries(entries));
      })
      .catch((e) => {
        if (!active || controller.signal.aborted) return;
        setResourceError(true);
        if ([401, 403, 404].includes((e as SiteRequestError).status ?? 0))
          fail(e);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, id, previewId, projectId, fail]);
  const executeCreatePreview = async () => {
    creating.current = true;
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    setVerified(false);
    previewKey.current ??= "preview-" + randomId();
    let openedRiskDialog = false;
    try {
      const r = await client.createPreview(id, previewKey.current);
      if (n !== seq.current) return;
      previewKey.current = null;
      buildKey.current = null;
      rejectedCandidate.current = false;
      setRiskDialogOpen(false);
      accept(r.value);
      setBuild(null);
      setLocale("");
      setRoute("");
      if (
        new URLSearchParams(window.location.hash.split("?")[1]).get("previewId")
      ) {
        window.history.replaceState(null, "", hrefFor(r.value.previewId));
      }
    } catch (e) {
      if (n === seq.current) {
        const err = e as SiteRequestError;
        if (err.status === 422 && hasAudienceRiskIssue(err.issues)) {
          previewKey.current = null;
          openedRiskDialog = true;
          setRiskAcknowledged(false);
          setRiskError(null);
          setRiskDialogOpen(true);
          void refreshPendingRisk();
        } else {
          fail(e);
          if ((err.status ?? 0) >= 400 && (err.status ?? 0) < 500)
            previewKey.current = null;
        }
      }
    } finally {
      if (n === seq.current) {
        setBusy(false);
        creating.current = false;
        if (!openedRiskDialog) {
          requestAnimationFrame(() => refresh.current?.focus());
        }
      }
    }
  };

  const refreshPendingRisk = async () => {
    const rSeq = ++riskSeq.current;
    setRiskLoading(true);
    setRiskError(null);
    try {
      const res = await client.audienceRisk(id);
      if (rSeq === riskSeq.current) setPendingRisk(res.value);
    } catch (e) {
      if (rSeq === riskSeq.current) {
        setPendingRisk(null);
        setRiskError(e instanceof Error ? e.message : "检查公开风险失败");
      }
    } finally {
      if (rSeq === riskSeq.current) setRiskLoading(false);
    }
  };

  const generate = async () => {
    if (site.value.draft.accessMode === "public") {
      setBusy(true);
      setError(null);
      try {
        const riskRes = await client.audienceRisk(id);
        const stateKind = riskState(riskRes.value).kind;
        if (stateKind === "unconfirmed" || stateKind === "stale") {
          setPendingRisk(riskRes.value);
          setRiskAcknowledged(false);
          setRiskError(null);
          riskConfirmKey.current = null;
          setRiskDialogOpen(true);
          setBusy(false);
          return;
        }
      } catch (e) {
        const status = (e as SiteRequestError).status;
        if (status === 401) {
          fail(e);
          setBusy(false);
          return;
        }
        // 403 or transient risk-check failure falls through to createPreview,
        // which remains the server authority and returns exact diagnostics.
      }
    }
    await executeCreatePreview();
  };

  const confirmRiskAndPreview = async () => {
    if (!pendingRisk || !administrator || !riskAcknowledged || busy) return;
    setBusy(true);
    setRiskError(null);
    riskConfirmKey.current ??= `preview-risk-${id}-${randomId()}`
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 128);
    try {
      await client.confirmAudienceRisk(
        id,
        coverageFromFlagged(pendingRisk.flagged),
        riskConfirmKey.current,
      );
      riskConfirmKey.current = null;
    } catch (e) {
      const status = (e as SiteRequestError).status;
      if (status !== undefined && status < 500) {
        riskConfirmKey.current = null;
      }
      setRiskError(e instanceof Error ? e.message : "公开风险确认失败");
      if (status === 422 || status === 409) {
        setRiskAcknowledged(false);
        void refreshPendingRisk();
      }
      setBusy(false);
      return;
    }
    await executeCreatePreview();
  };
  const queue = async () => {
    if (!preview || !verified || preview.stale) return;
    creating.current = true;
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    buildKey.current ??= "preview-build-" + randomId();
    try {
      const r = await client.previewBuild(
        id,
        preview.previewId,
        buildKey.current,
      );
      if (n === seq.current) {
        setBuild(r.value);
        buildKey.current = null;
      }
    } catch (e) {
      if (n === seq.current) fail(e);
    } finally {
      if (n === seq.current) {
        setBusy(false);
        creating.current = false;
        void check();
      }
    }
  };
  const manifest = preview ? previewManifest(preview) : null;
  useEffect(() => {
    const readRoute = () => {
      const params = new URLSearchParams(window.location.hash.split("?")[1]);
      setRoute(
        previewId &&
          params.get("siteId") === id &&
          params.get("previewId") === previewId
          ? (params.get("previewRoute") ?? "")
          : "",
      );
    };
    readRoute();
    window.addEventListener("hashchange", readRoute);
    return () => window.removeEventListener("hashchange", readRoute);
  }, [id, previewId]);

  const [pageRoute, routeAnchor = ""] = route.split("#");
  const faqs = preview && manifest ? previewFaqs(preview, manifest) : [];
  const linked =
    manifest?.documents.find((d) => d.route === pageRoute) ??
    faqs.find((faq) => faq.route === pageRoute);
  const selectedLocale =
    linked?.locale.target ??
    (manifest?.locales.targets.includes(locale)
      ? locale
      : (manifest?.locales.default ?? ""));
  const docs =
    manifest?.documents.filter((d) => d.locale.target === selectedLocale) ?? [];
  const selected =
    linked ??
    docs[0] ??
    faqs.find((faq) => faq.locale.target === selectedLocale);
  const previewHref = useCallback(
    (next: string) => hrefFor(previewId ?? "", next),
    [hrefFor, previewId],
  );
  const switchPreviewLocale = useCallback(
    (nextLocale: string) => {
      setLocale(nextLocale);
      const first = manifest?.documents.find(
        (doc) => doc.locale.target === nextLocale,
      );
      if (first) {
        window.location.hash = previewHref(first.route);
      } else {
        window.history.replaceState(null, "", hrefFor(previewId ?? ""));
        setRoute("");
      }
    },
    [hrefFor, manifest, previewHref, previewId],
  );
  const archived = site.value.lifecycle === "archived";
  return (
    <div className="space-y-3.5">
      <Section
        title="草稿预览与内容解析"
        description={
          site.value.currentPublicationId ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>仅限授权账号查看 · 当前线上发布</span>
              <CopyableId
                value={site.value.currentPublicationId}
                label="发布版本 ID"
                display={formatSnapshotPrefix(site.value.currentSnapshotNo)}
              />
            </span>
          ) : (
            "仅限授权账号查看 · 尚无当前发布版本"
          )
        }
        actions={
          <>
            <Button
              ref={refresh}
              type="button"
              size="sm"
              disabled={busy || archived}
              onClick={() => void generate()}
            >
              <ConsoleIcon name="refresh" size={14} />
              {busy ? "处理中…" : "重新解析并预览"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!preview || busy}
              onClick={() => void check()}
            >
              检查预览状态
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                !preview ||
                !verified ||
                preview.stale ||
                busy ||
                archived ||
                resourceError
              }
              onClick={() => void queue()}
            >
              创建此预览的构建
            </Button>
          </>
        }
      >
        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载受限预览…"
          />
        ) : null}
        {busy ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在处理预览请求…
          </p>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-destructive-border bg-destructive-surface p-4 text-sm text-destructive-surface-foreground"
          >
            {!error.referenceProblem && <p>{error.message}</p>}
            {error.referenceProblem ? (
              <PublicationReferenceDiagnostics
                projectId={projectId}
                items={error.referenceProblem.referenceDiagnostics}
                truncated={error.referenceProblem.diagnosticsTruncated}
                transient
              />
            ) : (
              error.issues?.map((i) => (
                <p key={i.pointer}>{issueLabel(i.pointer, i.code)}</p>
              ))
            )}
            <p className="mt-2">当前预览尚未重新验证；请重试检查或重新解析。</p>
          </div>
        ) : null}
        {!loading && !preview && !error ? (
          <div className="rounded-xl border border-dashed border-border p-12 text-center">
            <h3 className="font-medium text-foreground">还没有草稿预览</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              重新解析站点配置，读取已批准内容并生成受限预览。
            </p>
          </div>
        ) : null}
        {preview && manifest ? (
          <>
            <div
              role={preview.stale ? "alert" : "status"}
              className={`rounded-xl border p-4 text-sm ${
                preview.stale || !verified
                  ? "border-warning-border bg-warning-surface text-warning-surface-foreground"
                  : "border-success-border bg-success-surface text-success-surface-foreground"
              }`}
            >
              <p className="font-semibold">
                {preview.stale
                  ? "草稿预览已过期，请重新解析"
                  : verified
                    ? "解析有效 · 预览就绪"
                    : "预览状态尚未确认"}
              </p>
              {preview.staleReasons.map((reason) => (
                <p key={reason}>{staleReasonLabels[reason] ?? reason}</p>
              ))}
              <p className="mt-1">
                预览不会发布，也不会覆盖站点草稿或当前线上内容。
              </p>
            </div>
            <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_290px]">
              <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate">
                      受限预览 · {selected?.route ?? selectedLocale}
                    </span>
                    <StatusBadge tone="neutral">
                      分类 {selected?.audience ?? "无"}
                    </StatusBadge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {manifest.locales.targets.length > 3 ? (
                      <SelectControl
                        aria-label="预览语言"
                        className="w-28"
                        size="sm"
                        value={selectedLocale}
                        onChange={switchPreviewLocale}
                        options={manifest.locales.targets.map((l) => ({
                          value: l,
                          label: l,
                        }))}
                      />
                    ) : manifest.locales.targets.length > 0 ? (
                      <div
                        role="group"
                        aria-label="预览语言"
                        className="flex gap-1 rounded-lg border border-border bg-surface p-0.5"
                      >
                        {manifest.locales.targets.map((l) => (
                          <Button
                            key={l}
                            type="button"
                            size="xs"
                            variant={
                              selectedLocale === l ? "secondary" : "ghost"
                            }
                            aria-pressed={selectedLocale === l}
                            onClick={() => switchPreviewLocale(l)}
                          >
                            {l}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    <div
                      role="group"
                      aria-label="预览设备"
                      className="flex gap-1 rounded-lg border border-border bg-surface p-0.5"
                    >
                      {(["desktop", "mobile"] as const).map((mode) => (
                        <Button
                          key={mode}
                          type="button"
                          size="xs"
                          variant={
                            (mobile ? "mobile" : "desktop") === mode
                              ? "secondary"
                              : "ghost"
                          }
                          aria-pressed={
                            (mobile ? "mobile" : "desktop") === mode
                          }
                          onClick={() => setMobile(mode === "mobile")}
                        >
                          {mode === "desktop" ? "桌面" : "移动"}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
                <div
                  className={`${mobile ? "mx-auto max-w-[390px]" : ""}`}
                  style={
                    {
                      backgroundColor:
                        preview.snapshot.effectiveTheme.pageBackground,
                      color: preview.snapshot.effectiveTheme.bodyText,
                      "--preview-page":
                        preview.snapshot.effectiveTheme.pageBackground,
                      "--preview-text":
                        preview.snapshot.effectiveTheme.bodyText,
                      "--preview-link":
                        preview.snapshot.effectiveTheme.bodyLink,
                      "--preview-sidebar":
                        preview.snapshot.effectiveTheme.sidebarBackground,
                      "--preview-muted":
                        preview.snapshot.effectiveTheme.mutedText,
                      "--preview-border":
                        preview.snapshot.effectiveTheme.borderDivider,
                      "--preview-container":
                        preview.snapshot.effectiveTheme.containerBackground,
                    } as CSSProperties
                  }
                >
                  <div
                    className="border-b p-4 font-semibold"
                    style={{
                      borderColor:
                        preview.snapshot.effectiveTheme.borderDivider,
                      color: preview.snapshot.effectiveTheme.brandPrimary,
                    }}
                  >
                    {manifest.site.name}
                  </div>
                  <PreviewReader
                    manifest={manifest}
                    document={selected}
                    faqs={faqs.filter(
                      (faq) => faq.locale.target === selectedLocale,
                    )}
                    locale={selectedLocale}
                    resources={resources}
                    hrefFor={previewHref}
                    anchor={linked ? routeAnchor : ""}
                    navigationStarted={Boolean(route)}
                  />
                </div>
              </div>
              <aside
                className="min-w-0 space-y-4 rounded-xl border border-border bg-surface p-4"
                aria-label="站点内容解析结果"
              >
                <h3 className="text-sm font-semibold text-foreground">
                  站点内容解析结果
                </h3>
                {selected ? (
                  <p className="break-words text-sm">
                    {selected.title} · 已批准修订 #{selected.revision} ·{" "}
                    {selected.locale.actual}
                  </p>
                ) : null}
                <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-2.5 text-xs text-secondary-foreground">
                  <div className="space-y-1">
                    <span className="block text-[11px] text-muted-foreground">
                      预览标识
                    </span>
                    <CopyableId value={preview.previewId} label="预览 ID" />
                  </div>
                  <div className="space-y-1">
                    <span className="block text-[11px] text-muted-foreground">
                      关联快照
                    </span>
                    <CopyableId
                      value={preview.publicationId}
                      label="关联快照 ID"
                      prefix={formatSnapshotPrefix(
                        preview.snapshotNo ?? preview.snapshot.snapshotNo,
                      )}
                    />
                  </div>
                  <div className="flex items-center justify-between border-t border-border pt-1 text-[11px] text-muted-foreground">
                    <span>解析时间</span>
                    <span>
                      {new Date(preview.createdAt).toLocaleString("zh-CN")}
                    </span>
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-2.5 rounded-xl border border-border bg-muted/25 p-3 text-xs">
                  <div>
                    <dt className="text-[11px] text-muted-foreground">
                      可见文档
                    </dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {preview.snapshot.summary.visible}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">
                      隐藏记录
                    </dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {preview.snapshot.summary.hidden}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">
                      导航树
                    </dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {preview.snapshot.summary.navigationTrees}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">
                      固定素材
                    </dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {preview.snapshot.summary.assets}
                    </dd>
                  </div>
                </dl>
                <details className="text-xs">
                  <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                    查看完整解析计数（
                    {summaryRows(preview.snapshot.summary).length} 项）
                  </summary>
                  <dl className="mt-2.5 space-y-1.5 text-xs">
                    {summaryRows(preview.snapshot.summary).map((row) => (
                      <div
                        key={row.label}
                        className="flex justify-between gap-3"
                      >
                        <dt title={row.hint} className="text-muted-foreground">
                          {row.label}
                        </dt>
                        <dd className="font-medium text-foreground">
                          {row.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </details>
                {preview.snapshot.summary.hidden > 0 ||
                preview.snapshot.summary.fallback > 0 ||
                preview.snapshot.summary.archivedSpaces > 0 ||
                preview.snapshot.summary.navDroppedPages > 0 ||
                (preview.snapshot.summary.documentLinks?.textOnly ?? 0) > 0 ||
                (preview.snapshot.referenceDiagnostics?.length ?? 0) > 0 ||
                (preview.snapshot.summary.faqs !== undefined &&
                  (preview.snapshot.summary.faqs.hidden > 0 ||
                    preview.snapshot.summary.faqs.fallback > 0 ||
                    preview.snapshot.summary.faqs.archivedCategories.length >
                      0)) ? (
                  <div
                    role="status"
                    className="rounded-xl border border-warning-border bg-warning-surface p-3 text-sm text-warning-surface-foreground"
                  >
                    存在隐藏、回退、归档排除、导航丢弃或引用告警，请核对解析结果。
                  </div>
                ) : null}
                {(preview.snapshot.referenceDiagnostics ?? []).length > 0 ? (
                  <div className="rounded-xl border border-warning-border bg-warning-surface p-3 text-xs text-warning-surface-foreground">
                    <PublicationReferenceDiagnostics
                      projectId={projectId}
                      items={preview.snapshot.referenceDiagnostics ?? []}
                      truncated={preview.snapshot.diagnosticsTruncated}
                      title="本预览快照的文档链接与摘录诊断"
                    />
                  </div>
                ) : null}
                {resourceError ? (
                  <div className="rounded-lg border border-destructive-border bg-destructive-surface p-2 text-sm text-destructive-surface-foreground">
                    固定素材暂不可用，请重新解析后重试。
                  </div>
                ) : null}
                {build ? (
                  <div
                    role="status"
                    className="space-y-1.5 rounded-lg border border-info-border bg-info-surface p-2.5 text-sm text-info-surface-foreground"
                  >
                    <p>
                      已创建候选构建；请前往发布页查看进度，成功后仍待激活。
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <CopyableId
                        value={build.buildId}
                        label="构建 ID"
                        prefix={formatBuildPrefix(build.buildNo)}
                      />
                      <CopyableId
                        value={build.publicationId}
                        label="快照 ID"
                        prefix={formatSnapshotPrefix(
                          preview.snapshotNo ?? preview.snapshot.snapshotNo,
                        )}
                      />
                    </div>
                  </div>
                ) : null}
              </aside>
            </div>
          </>
        ) : null}
      </Section>

      {riskDialogOpen && (
        <Dialog
          open={riskDialogOpen}
          onOpenChange={(open) => {
            if (!busy) setRiskDialogOpen(open);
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
              <DialogTitleWithHelp help="当前站点为公开访问模式，包含非 Public 受众内容。确认公开范围后将立即生成草稿预览（不会影响线上服务）。">
                确认公开范围并生成预览
              </DialogTitleWithHelp>
            </DialogHeader>
            <DialogBody>
              <InlineAudienceRiskBlock
                risk={pendingRisk}
                loading={riskLoading}
                error={riskError}
                administrator={administrator}
                acknowledged={riskAcknowledged}
                disabled={busy}
                ackId="preview-risk-ack"
                onAcknowledgeChange={setRiskAcknowledged}
                onRetry={() => void refreshPendingRisk()}
                onOpenAccessTab={
                  onOpenAccessTab
                    ? () => {
                        setRiskDialogOpen(false);
                        onOpenAccessTab();
                      }
                    : undefined
                }
              />
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setRiskDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={
                  busy || riskLoading || !administrator || !riskAcknowledged
                }
                onClick={() => void confirmRiskAndPreview()}
              >
                {busy ? "处理中…" : "确认风险并生成预览"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
