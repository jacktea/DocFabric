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
  type SitePreview,
  type SiteRequestError,
  type PublicationBuild,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { PublicationReferenceDiagnostics } from "./PublicationReferenceDiagnostics.tsx";
import { PreviewReader } from "./PreviewReader.tsx";
import {
  previewFaqs,
  previewManifest,
  staleReasonLabels,
} from "./sitePreview.ts";
import { issueLabel, summaryRows } from "./sitePublications.ts";
import { UiSelect } from "../common/Select.tsx";

const button = "console-button text-sm disabled:cursor-not-allowed";
const primary =
  "console-button console-button-primary text-sm disabled:cursor-not-allowed";
export function SitePreviewTab({ site }: { site: Tagged<Site> }) {
  // Remount before rendering a different identity/Site, so previous read-only
  // content cannot flash while the next admission request is pending.
  const auth = useAuth();
  const session = useMemo(
    () => crypto.randomUUID(),
    [
      site.value.siteId,
      auth.session?.principalId,
      auth.session?.organizationId,
    ],
  );
  return <SitePreviewSession key={session} site={site} />;
}

function SitePreviewSession({ site }: { site: Tagged<Site> }) {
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
  const seq = useRef(0),
    creating = useRef(false),
    previewKey = useRef<string | null>(null),
    buildKey = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null),
    refresh = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<SitePreview | null>(null);
  const rejectedCandidate = useRef(false);
  const accept = useCallback(
    (value: SitePreview) => {
      previewRef.current = value;
      setPreview(value);
      setVerified(true);
      setError(null);
      sessionStorage.setItem(storageKey, value.previewId);
    },
    [storageKey],
  );
  const fail = useCallback((e: unknown) => {
    const err =
      e instanceof Error
        ? (e as SiteRequestError)
        : (new Error("预览暂不可用") as SiteRequestError);
    setError(err);
    setVerified(false);
    if (err.referenceProblem) rejectedCandidate.current = true;
    if ([401, 403, 404].includes(err.status ?? 0)) {
      setPreview(null);
      previewRef.current = null;
      setResources({});
    }
  }, []);
  const check = useCallback(async () => {
    const current = previewRef.current;
    if (!current || creating.current) return;
    const n = ++seq.current;
    try {
      const r = await client.preview(id, current.previewId);
      if (n === seq.current) {
        if (rejectedCandidate.current) {
          previewRef.current = r.value;
          setPreview(r.value);
        } else accept(r.value);
      }
    } catch (e) {
      if (n === seq.current) fail(e);
    }
  }, [client, id, accept, fail]);
  useEffect(() => {
    const n = ++seq.current;
    setPreview(null);
    previewRef.current = null;
    setVerified(false);
    setError(null);
    setBuild(null);
    setResources({});
    setLoading(true);
    creating.current = false;
    setBusy(false);
    previewKey.current = null;
    buildKey.current = null;
    heading.current?.focus();
    const params = new URLSearchParams(window.location.hash.split("?")[1]);
    const requested =
      params.get("siteId") === id ? params.get("previewId") : null;
    const saved = requested ?? sessionStorage.getItem(storageKey);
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
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === "visible") void check();
    };
    const timer = window.setInterval(visible, 5000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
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
    const assets = previewManifest(previewRef.current).assets;
    void Promise.all(
      assets.map(async (asset) => {
        const result = await client.previewAsset(id, previewId, asset.assetId);
        // Rendering uses only verified bytes of the exact resource set.
        const v = result.value;
        if (
          v.version !== asset.version ||
          v.sha256 !== asset.resource.sha256 ||
          v.mediaType !== asset.resource.mediaType
        )
          throw new Error("素材不匹配");
        // SVG/PDF remain fixed downloadable resources; do not execute active media.
        return [
          asset.assetId,
          `data:${/^image\/(png|jpeg|gif|webp)$/.test(v.mediaType) ? v.mediaType : "application/octet-stream"};base64,${v.content}`,
        ] as const;
      }),
    )
      .then((entries) => {
        if (active) setResources(Object.fromEntries(entries));
      })
      .catch((e) => {
        if (active) {
          setResourceError(true);
          if ([401, 403, 404].includes((e as SiteRequestError).status ?? 0))
            fail(e);
        }
      });
    return () => {
      active = false;
    };
  }, [client, id, previewId, fail]);
  const generate = async () => {
    creating.current = true;
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    setVerified(false);
    previewKey.current ??= "preview-" + crypto.randomUUID();
    try {
      const r = await client.createPreview(id, previewKey.current);
      if (n !== seq.current) return;
      previewKey.current = null;
      buildKey.current = null;
      rejectedCandidate.current = false;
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
        fail(e);
        if (
          ((e as SiteRequestError).status ?? 0) >= 400 &&
          ((e as SiteRequestError).status ?? 0) < 500
        )
          previewKey.current = null;
      }
    } finally {
      if (n === seq.current) {
        setBusy(false);
        creating.current = false;
        requestAnimationFrame(() => refresh.current?.focus());
      }
    }
  };
  const queue = async () => {
    if (!preview || !verified || preview.stale) return;
    creating.current = true;
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    buildKey.current ??= "preview-build-" + crypto.randomUUID();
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
  const archived = site.value.lifecycle === "archived";
  return (
    <section className="space-y-5" aria-label="草稿预览与解析">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
            草稿预览与内容解析
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            仅限授权账号查看 · 当前线上发布{" "}
            {site.value.currentPublicationId ?? "尚无"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            ref={refresh}
            className={primary}
            disabled={busy || archived}
            onClick={() => void generate()}
          >
            {busy ? "处理中…" : "重新解析并预览"}
          </button>
          <button
            className={button}
            disabled={!preview || busy}
            onClick={() => void check()}
          >
            检查预览状态
          </button>
          <button
            className={button}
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
          </button>
        </div>
      </header>
      {loading ? <p role="status">正在加载受限预览…</p> : null}
      {busy ? <p role="status">正在处理预览请求…</p> : null}
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm"
        >
          {!error.referenceProblem && <p>{error.message}</p>}
          {error.referenceProblem ? (
            <PublicationReferenceDiagnostics
              projectId={projectId}
              report={error.referenceProblem}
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
        <div className="rounded-xl border border-dashed border-slate-200 p-12 text-center">
          <h3 className="font-medium">还没有草稿预览</h3>
          <p className="mt-2 text-sm text-slate-500">
            重新解析站点配置，读取已批准内容并生成受限预览。
          </p>
        </div>
      ) : null}
      {preview && manifest ? (
        <>
          <div
            role={preview.stale ? "alert" : "status"}
            className={`rounded-xl border p-4 text-sm ${preview.stale || !verified ? "border-amber-200 bg-amber-50 text-amber-900" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}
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
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <div className="flex items-center gap-2">
              <span className="console-muted whitespace-nowrap">语言</span>
              <UiSelect
                aria-label="预览语言"
                className="w-28"
                value={selectedLocale}
                onChange={(val) => {
                  setLocale(val);
                  const first = manifest.documents.find(
                    (doc) => doc.locale.target === val,
                  );
                  if (first) window.location.hash = previewHref(first.route);
                  else {
                    window.history.replaceState(
                      null,
                      "",
                      hrefFor(previewId ?? ""),
                    );
                    setRoute("");
                  }
                }}
                options={manifest.locales.targets.map((l) => ({
                  value: l,
                  label: l,
                }))}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="console-muted whitespace-nowrap">页面</span>
              <UiSelect
                aria-label="预览页面"
                className="min-w-44 max-w-xs"
                value={selected?.route ?? ""}
                onChange={(val) => {
                  window.location.hash = previewHref(val);
                }}
                options={docs.map((d) => ({
                  value: d.route,
                  label: d.title,
                }))}
              />
            </div>
            <span>
              产品版本 {manifest.productVersion?.label ?? "不限定"} · 分类{" "}
              {selected?.audience ?? "无"}
            </span>
            <button
              className={button}
              onClick={() => setMobile(!mobile)}
              aria-pressed={mobile}
            >
              {mobile ? "切换桌面预览" : "切换移动预览"}
            </button>
          </div>
          <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_290px]">
            <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-4 py-2 text-xs text-slate-500 break-all">
                受限预览 · {selected?.route ?? selectedLocale}
              </div>
              <div
                className={`${mobile ? "mx-auto max-w-[390px]" : ""}`}
                style={
                  {
                    backgroundColor:
                      preview.snapshot.effectiveTheme.pageBackground,
                    color: preview.snapshot.effectiveTheme.bodyText,
                    "--preview-link": preview.snapshot.effectiveTheme.bodyLink,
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
                  className="border-b border-slate-200 p-4 font-semibold"
                  style={{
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
              className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4"
              aria-label="站点内容解析结果"
            >
              <h3 className="font-semibold text-sm text-slate-900">
                站点内容解析结果
              </h3>
              {selected ? (
                <p className="break-words text-sm">
                  {selected.title} · 已批准修订 #{selected.revision} ·{" "}
                  {selected.locale.actual}
                </p>
              ) : null}
              <div className="space-y-2 rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-xs text-slate-600">
                <div>
                  <span className="text-[11px] text-slate-400 block mb-0.5">
                    预览标识
                  </span>
                  <div className="flex items-center justify-between font-mono text-[11px] text-slate-700 bg-white px-2 py-1 rounded border border-slate-200/80">
                    <span className="truncate" title={preview.previewId}>
                      {preview.previewId.slice(0, 16)}…
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void navigator.clipboard.writeText(preview.previewId)
                      }
                      className="text-brand-600 hover:text-brand-800 text-[10px] ml-1 shrink-0"
                      title="复制完整预览标识"
                    >
                      复制
                    </button>
                  </div>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block mb-0.5">
                    关联快照
                  </span>
                  <div className="flex items-center justify-between font-mono text-[11px] text-slate-700 bg-white px-2 py-1 rounded border border-slate-200/80">
                    <span className="truncate" title={preview.publicationId}>
                      {preview.publicationId.slice(0, 16)}…
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void navigator.clipboard.writeText(
                          preview.publicationId,
                        )
                      }
                      className="text-brand-600 hover:text-brand-800 text-[10px] ml-1 shrink-0"
                      title="复制完整快照标识"
                    >
                      复制
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-200/50">
                  <span>解析时间</span>
                  <span>
                    {new Date(preview.createdAt).toLocaleString("zh-CN")}
                  </span>
                </div>
              </div>
              <dl className="space-y-2 text-sm">
                {summaryRows(preview.snapshot.summary).map((row) => (
                  <div key={row.label} className="flex justify-between gap-3">
                    <dt title={row.hint}>{row.label}</dt>
                    <dd className="font-medium">{row.value}</dd>
                  </div>
                ))}
              </dl>
              {preview.snapshot.summary.hidden > 0 ||
              preview.snapshot.summary.fallback > 0 ||
              preview.snapshot.summary.archivedSpaces > 0 ||
              preview.snapshot.summary.navDroppedPages > 0 ||
              (preview.snapshot.summary.faqs !== undefined &&
                (preview.snapshot.summary.faqs.hidden > 0 ||
                  preview.snapshot.summary.faqs.fallback > 0 ||
                  preview.snapshot.summary.faqs.archivedCategories.length >
                    0)) ? (
                <p className="rounded bg-amber-50 p-3 text-sm text-amber-800">
                  存在隐藏、回退、归档排除或导航丢弃告警，请核对解析结果。
                </p>
              ) : null}
              {resourceError ? (
                <p role="alert" className="text-sm text-rose-700">
                  固定素材暂不可用，请重新解析后重试。
                </p>
              ) : null}
              {build ? (
                <p role="status" className="break-all text-sm text-brand-700">
                  已创建构建 {build.buildId} · 快照 {build.publicationId}
                  。请前往发布页查看进度；成功后仍待激活。
                </p>
              ) : null}
            </aside>
          </div>
        </>
      ) : null}
    </section>
  );
}
