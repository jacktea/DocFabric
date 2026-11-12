import { useMemo } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  renderKdocHtml,
  type KDocNode,
  type KdocRenderContext,
} from "@docfabric/kdoc-renderer";
import "@docfabric/kdoc-renderer/styles.css";
import type {
  PreviewBindings,
  PreviewDocument,
  PreviewManifest,
  PreviewNavigation,
} from "./sitePreview.ts";

/** Copy one code block from the shared markup (same affordance as the reader). */
function copyCode(button: HTMLElement) {
  const figure = button.closest(".kdoc-code");
  const code = figure?.querySelector(".kdoc-code-text")?.textContent ?? "";
  if (!code) return;
  const pending = navigator.clipboard?.writeText(code);
  if (!pending) return;
  void pending.then(() => {
    const previous = button.textContent;
    button.textContent = "已复制";
    button.classList.add("copied");
    window.setTimeout(() => {
      button.textContent = previous ?? "复制";
      button.classList.remove("copied");
    }, 1200);
  });
}

export function PreviewReader({
  manifest,
  document,
  locale,
  resources,
  onNavigate,
}: {
  manifest: PreviewManifest;
  document: PreviewDocument | undefined;
  locale: string;
  resources: Record<string, string>;
  onNavigate: (route: string) => void;
}) {
  const navigate = (items: PreviewNavigation[]): ReactNode => (
    <ul className="space-y-2">
      {items.map((item, i) => {
        const target = item.target;
        const doc =
          target?.kind === "document"
            ? manifest.documents.find(
                (d) =>
                  d.documentId === target.documentId &&
                  d.locale.target === locale,
              )
            : undefined;
        return (
          <li key={i}>
            {doc ? (
              <button
                className="text-left text-sm underline-offset-4 hover:underline"
                onClick={() => onNavigate(doc.route)}
                aria-current={
                  document?.route === doc.route ? "page" : undefined
                }
              >
                {item.label}
              </button>
            ) : (
              <span className="text-sm font-medium">{item.label}</span>
            )}
            {item.children?.length ? (
              <div className="mt-2 pl-3">{navigate(item.children)}</div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  const html = useMemo(() => {
    if (!document) return "";
    const contextFor = (bindings: PreviewBindings): KdocRenderContext => ({
      resolveImage(blockId) {
        const pin = bindings.assets.find((b) => b.blockId === blockId);
        const asset = manifest.assets.find(
          (a) => a.assetId === pin?.assetId && a.version === pin?.version,
        );
        const src = pin ? resources[pin.assetId] : undefined;
        if (!asset || !src) return null;
        return { src, alt: asset.defaultAltText };
      },
      resolveAttachment(blockId) {
        const pin = bindings.assets.find((b) => b.blockId === blockId);
        const asset = manifest.assets.find(
          (a) => a.assetId === pin?.assetId && a.version === pin?.version,
        );
        const href = pin ? resources[pin.assetId] : undefined;
        if (!asset || !href) return null;
        return { href, mediaType: asset.resource.mediaType };
      },
      resolveSnippet(blockId) {
        const pin = bindings.snippets.find((b) => b.blockId === blockId);
        const snippet = manifest.snippets.find(
          (s) =>
            s.snippetId === pin?.snippetId &&
            s.revision === pin.revision &&
            s.locale === pin.locale,
        );
        return snippet
          ? {
              content: snippet.body.content as KDocNode[],
              context: contextFor(snippet.bindings),
            }
          : null;
      },
      resolveDocument(blockId, attrs) {
        const pin = bindings.documents.find((b) => b.blockId === blockId);
        const target = manifest.documents.find(
          (d) =>
            d.documentId === pin?.documentId &&
            d.locale.target === pin.targetLocale,
        );
        if (!target) return null;
        const anchor =
          typeof attrs.blockId === "string" ? `#${attrs.blockId}` : "";
        return { href: target.route + anchor, title: target.title };
      },
    });
    return renderKdocHtml(document.body.content as KDocNode[], {
      context: contextFor(document.bindings),
      idPrefix: "preview-block-",
    });
  }, [document, manifest, resources]);

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const copy = target.closest<HTMLElement>("[data-copy-code]");
    if (copy) {
      copyCode(copy);
      return;
    }
    const route = target.closest<HTMLElement>("[data-kdoc-route]");
    if (route) {
      event.preventDefault();
      onNavigate(route.dataset.kdocRoute ?? "");
    }
  };

  return (
    <div className="grid min-w-0 md:grid-cols-[180px_minmax(0,1fr)]">
      <nav
        aria-label="预览目录"
        className="border-b p-4 md:border-b-0 md:border-r"
        style={{
          backgroundColor: "var(--preview-sidebar)",
          borderColor: "var(--preview-border)",
        }}
      >
        {navigate(
          manifest.navigation.find((n) => n.targetLocale === locale)?.items ??
            [],
        )}
      </nav>
      <article
        className="flex-1 min-w-0 break-words p-6 overflow-y-auto"
        aria-label="快照正文"
      >
        <div className="mx-auto max-w-[820px]">
          {document ? (
            <>
              <p className="text-xs" style={{ color: "var(--preview-muted)" }}>
                已批准修订 #{document.revision} · {document.locale.actual}
                {document.locale.fallback ? " · 未翻译，显式回退" : ""}
              </p>
              <h2 className="mt-3 text-2xl font-semibold mb-6">
                {document.title}
              </h2>
              <div className="kdoc-body" onClick={handleClick}>
                <div dangerouslySetInnerHTML={{ __html: html }} />
              </div>
            </>
          ) : (
            <p className="py-12 text-center text-sm">
              此语言没有可见的已批准内容
            </p>
          )}
        </div>
      </article>
    </div>
  );
}
