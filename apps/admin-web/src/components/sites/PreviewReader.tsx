import { useEffect, useMemo, useRef } from "react";
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import {
  renderKdocHtml,
  revealKdocAnchor,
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

const wrapperOf = (target: HTMLElement | null) =>
  target?.closest<HTMLElement>(".kdoc-ref-wrapper") ?? null;
const triggerOf = (wrapper: Element) =>
  wrapper.querySelector<HTMLButtonElement>(".kdoc-ref-marker");
const popoverOf = (wrapper: Element) =>
  wrapper.querySelector<HTMLElement>(".kdoc-ref-popover");

function setExcerptOpen(wrapper: Element, open: boolean) {
  const popover = popoverOf(wrapper);
  const trigger = triggerOf(wrapper);
  if (!popover || !trigger) return;
  popover.hidden = !open;
  trigger.setAttribute("aria-expanded", open ? "true" : "false");
}

export function PreviewReader({
  manifest,
  document,
  faqs,
  locale,
  resources,
  hrefFor,
  anchor,
  navigationStarted,
}: {
  manifest: PreviewManifest;
  document: PreviewDocument | undefined;
  faqs: PreviewDocument[];
  locale: string;
  resources: Record<string, string>;
  hrefFor: (route: string) => string;
  anchor: string;
  navigationStarted: boolean;
}) {
  const article = useRef<HTMLElement>(null);
  const contentHeading = useRef<HTMLHeadingElement>(null);
  // Hover is only an enhancement: a pointer user who hovers and then clicks
  // wants the layer to stay, and a second click still closes it. The published
  // reader shares this rule in attachExcerptPopovers.
  const hoverOpened = useRef(new WeakSet<Element>());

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
              <a
                className="text-left text-sm underline-offset-4 hover:underline"
                href={hrefFor(doc.route)}
                aria-current={
                  document?.route === doc.route ? "page" : undefined
                }
              >
                {item.label}
              </a>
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
      resolveDocument(blockId, attrs, occurrenceId) {
        const pin = bindings.documents.find(
          (b) =>
            b.blockId === blockId &&
            b.occurrenceId === occurrenceId &&
            b.documentId === attrs.documentId,
        );
        const target = manifest.documents.find(
          (d) =>
            d.documentId === pin?.documentId &&
            d.locale.target === pin.targetLocale,
        );
        if (!target) return null;
        const anchor =
          typeof attrs.blockId === "string" ? `#${attrs.blockId}` : "";
        return { href: hrefFor(target.route + anchor), title: target.title };
      },
      // Publication V2: the shared renderer owns the marker/popover markup
      // (T035); this host only selects the frozen entry for this document and
      // resolves the optional same-snapshot "open original" route.
      resolveExcerpt(blockId) {
        if (manifest.version !== 2 || !document) return null;
        const excerpt = (manifest.excerpts ?? []).find(
          (candidate) =>
            candidate.sourceBlockId === blockId &&
            (!candidate.sourceLocale ||
              candidate.sourceLocale === document.locale.target),
        );
        if (!excerpt) return null;
        if (!excerpt.available || !excerpt.target) return { available: false };
        const target = excerpt.target;
        const targetDocument = manifest.documents.find(
          (candidate) =>
            candidate.documentId === target.documentId &&
            candidate.locale.target === target.locale.target,
        );
        return {
          available: true,
          target: {
            documentId: target.documentId,
            revision: target.revision,
            locale: target.locale.target,
            title: target.title,
            blockId: target.blockId,
            content: target.content as KDocNode[],
          },
          href: targetDocument
            ? hrefFor(targetDocument.route + "#" + target.blockId)
            : undefined,
        };
      },
    });
    return renderKdocHtml(document.body.content as KDocNode[], {
      context: contextFor(document.bindings),
      idPrefix: "preview-block-",
      blockHref: (blockId) => hrefFor(document.route + "#" + blockId),
    });
  }, [document, manifest, resources, hrefFor]);

  const markup = useMemo(() => ({ __html: html }), [html]);

  useEffect(() => {
    if (!navigationStarted) return;
    const fragment = anchor
      ? window.document.getElementById("preview-block-" + anchor)
      : null;
    if (fragment && article.current?.contains(fragment)) {
      revealKdocAnchor(fragment);
    } else {
      contentHeading.current?.focus();
    }
  }, [anchor, document?.route, navigationStarted, markup]);

  const closeAll = (except?: Element) => {
    article.current
      ?.querySelectorAll<HTMLElement>(".kdoc-ref-wrapper")
      .forEach((wrapper) => {
        if (wrapper === except) return;
        setExcerptOpen(wrapper, false);
      });
  };

  const openExcerpt = (wrapper: Element) => {
    closeAll(wrapper);
    setExcerptOpen(wrapper, true);
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const copy = target.closest<HTMLElement>("[data-copy-code]");
    if (copy) {
      copyCode(copy);
      return;
    }
    const close = target.closest<HTMLElement>(".kdoc-ref-close");
    if (close) {
      const wrapper = wrapperOf(close);
      if (wrapper) {
        setExcerptOpen(wrapper, false);
        triggerOf(wrapper)?.focus();
      }
      return;
    }
    const wrapper = wrapperOf(target);
    if (wrapper) {
      const trigger = target.closest<HTMLButtonElement>(".kdoc-ref-marker");
      if (trigger) {
        const popover = popoverOf(wrapper);
        if (popover?.hidden) {
          hoverOpened.current.delete(wrapper);
          openExcerpt(wrapper);
        } else if (hoverOpened.current.has(wrapper)) {
          hoverOpened.current.delete(wrapper);
        } else {
          setExcerptOpen(wrapper, false);
        }
      }
      return;
    }
    closeAll();
    const link = target.closest<HTMLAnchorElement>("a");
    if (!link) return;
    const url = new URL(link.href, window.location.href);
    const previewRoute = new URLSearchParams(url.hash.split("?")[1] ?? "").get(
      "previewRoute",
    );
    if (!previewRoute || !document) return;
    const [route, fragment] = previewRoute.split("#");
    if (!fragment || route !== document.route) return;
    const element = window.document.getElementById("preview-block-" + fragment);
    if (element && article.current?.contains(element)) {
      event.preventDefault();
      revealKdocAnchor(element);
    }
  };

  const handleMouseOver = (event: ReactMouseEvent<HTMLDivElement>) => {
    const wrapper = wrapperOf(event.target as HTMLElement);
    if (!wrapper) return;
    hoverOpened.current.add(wrapper);
    const popover = popoverOf(wrapper);
    if (popover?.hidden) openExcerpt(wrapper);
  };

  const handleMouseOut = (event: ReactMouseEvent<HTMLDivElement>) => {
    const wrapper = wrapperOf(event.target as HTMLElement);
    if (!wrapper) return;
    const next = event.relatedTarget as Node | null;
    if (next && wrapper.contains(next)) return;
    if (wrapper.contains(window.document.activeElement)) return;
    hoverOpened.current.delete(wrapper);
    setExcerptOpen(wrapper, false);
  };

  const handleFocus = (event: ReactFocusEvent<HTMLElement>) => {
    const wrapper = wrapperOf(event.target as HTMLElement);
    if (wrapper) openExcerpt(wrapper);
  };

  const handleBlur = (event: ReactFocusEvent<HTMLElement>) => {
    const wrapper = wrapperOf(event.target as HTMLElement);
    if (!wrapper) return;
    const next = event.relatedTarget as Node | null;
    if (next && wrapper.contains(next)) return;
    if (wrapper.matches(":hover")) return;
    setExcerptOpen(wrapper, false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    const open = article.current?.querySelector<HTMLElement>(
      ".kdoc-ref-wrapper .kdoc-ref-popover:not([hidden])",
    );
    const wrapper = open?.closest<HTMLElement>(".kdoc-ref-wrapper");
    if (!wrapper) return;
    event.preventDefault();
    event.stopPropagation();
    setExcerptOpen(wrapper, false);
    triggerOf(wrapper)?.focus();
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
        {faqs.length > 0 && (
          <ul className="mt-4 space-y-2 border-t pt-4">
            {faqs.map((faq) => (
              <li key={faq.route}>
                <a
                  className="text-sm hover:underline"
                  href={hrefFor(faq.route)}
                  aria-current={
                    document?.route === faq.route ? "page" : undefined
                  }
                >
                  {faq.title}
                </a>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <article
        ref={article}
        tabIndex={0}
        className="flex-1 min-w-0 break-words p-6 overflow-y-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
        aria-label="快照正文"
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      >
        <div className="mx-auto max-w-[820px]">
          {document ? (
            <>
              {document.locale.fallback ? (
                <p
                  className="text-xs"
                  style={{ color: "var(--preview-muted)" }}
                >
                  未翻译，显示 {document.locale.actual} 内容
                </p>
              ) : null}
              <h2
                ref={contentHeading}
                tabIndex={-1}
                className="mt-3 text-2xl font-semibold mb-6"
              >
                {document.title}
              </h2>
              <div
                className="kdoc-body"
                onClick={handleClick}
                onMouseOver={handleMouseOver}
                onMouseOut={handleMouseOut}
              >
                <div dangerouslySetInnerHTML={markup} />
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
