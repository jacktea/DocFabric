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
  PreviewExcerpt,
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

function excerptText(nodes: KDocNode[] | undefined): string {
  let text = "";
  for (const node of nodes ?? []) {
    if (node.type === "text") text += node.text ?? "";
    else if (node.type === "hardBreak") text += " ";
    if (node.content) text += excerptText(node.content);
  }
  return text;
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

/** V2 excerpt marker + popover; target identity is present only when available. */
function buildExcerptMarker(
  excerpt: PreviewExcerpt,
  id: string,
  openHref: string | undefined,
): HTMLElement | null {
  const target = excerpt.target;
  if (!target) return null;
  const wrapper = document.createElement("div");
  wrapper.className = "kdoc-ref-wrapper";
  if (id) wrapper.id = id;
  wrapper.setAttribute("data-block-id", excerpt.sourceBlockId);

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "kdoc-ref-marker";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  const badge = document.createElement("span");
  badge.className = "kdoc-ref-badge";
  badge.textContent = "段落引用";
  const text = document.createElement("span");
  text.className = "kdoc-ref-text";
  const title = document.createElement("span");
  title.className = "kdoc-ref-title";
  title.textContent = target.title;
  const preview = document.createElement("span");
  preview.className = "kdoc-ref-preview";
  preview.textContent =
    excerptText(target.content).trim().slice(0, 160) || "（无文字内容）";
  text.append(title, preview);
  const arrow = document.createElement("span");
  arrow.className = "kdoc-ref-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "⌄";
  trigger.append(badge, text, arrow);

  const popover = document.createElement("div");
  popover.className = "kdoc-ref-popover";
  popover.hidden = true;
  popover.tabIndex = -1;
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", `引用内容：${target.title}`);
  const head = document.createElement("div");
  head.className = "kdoc-ref-popover-head";
  const popoverTitle = document.createElement("span");
  popoverTitle.className = "kdoc-ref-popover-title";
  popoverTitle.textContent = target.title;
  const source = document.createElement("span");
  source.className = "kdoc-ref-source";
  source.textContent = `已批准修订 #${target.revision} · ${target.locale.target}`;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "kdoc-ref-close";
  close.setAttribute("aria-label", "关闭引用浮层");
  close.textContent = "×";
  head.append(popoverTitle, source, close);

  const body = document.createElement("div");
  body.className = "kdoc-ref-popover-body kdoc-body";
  const template = document.createElement("template");
  template.innerHTML = renderKdocHtml(target.content as KDocNode[], {
    emitIds: false,
  });
  for (const element of template.content.querySelectorAll("[data-block-id]"))
    element.removeAttribute("data-block-id");
  body.append(template.content);
  if (openHref) {
    const open = document.createElement("a");
    open.className = "kdoc-ref-open";
    open.href = openHref;
    open.textContent = "打开原文";
    body.append(open);
  }
  popover.append(head, body);
  wrapper.append(trigger, popover);
  return wrapper;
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
    });
    const rendered = renderKdocHtml(document.body.content as KDocNode[], {
      context: contextFor(document.bindings),
      idPrefix: "preview-block-",
      blockHref: (blockId) => hrefFor(document.route + "#" + blockId),
    });
    if (manifest.version !== 2) return rendered;

    const excerpts = (manifest.excerpts ?? []).filter(
      (excerpt) =>
        !excerpt.sourceLocale ||
        excerpt.sourceLocale === document.locale.target,
    );
    const byBlock = new Map(
      excerpts.map((excerpt) => [excerpt.sourceBlockId, excerpt]),
    );
    const referenceIds: string[] = [];
    const collect = (nodes: KDocNode[] | undefined) => {
      for (const node of nodes ?? []) {
        if (node.type === "documentRef" && node.id) referenceIds.push(node.id);
        if (node.content) collect(node.content);
      }
    };
    collect(document.body.content as KDocNode[]);
    const template = window.document.createElement("template");
    template.innerHTML = rendered;
    for (const blockId of referenceIds) {
      const element = template.content.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(blockId)}"]`,
      );
      if (!element) continue;
      const excerpt = byBlock.get(blockId);
      const id = element.id;
      if (excerpt?.available && excerpt.target) {
        const targetDocument = manifest.documents.find(
          (candidate) =>
            candidate.documentId === excerpt.target!.documentId &&
            candidate.locale.target === excerpt.target!.locale.target,
        );
        const openHref = targetDocument
          ? hrefFor(targetDocument.route + "#" + excerpt.target.blockId)
          : undefined;
        const marker = buildExcerptMarker(excerpt, id, openHref);
        if (marker) {
          element.replaceWith(marker);
          continue;
        }
      }
      // Unavailable or missing excerpts are neutral: no target identity,
      // title, revision or hidden count may leak into the preview.
      const placeholder = window.document.createElement("div");
      placeholder.className = "kdoc-missing";
      if (id) placeholder.id = id;
      placeholder.setAttribute("data-block-id", blockId);
      placeholder.textContent = "段落摘录不可用。";
      element.replaceWith(placeholder);
    }
    return template.innerHTML;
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
        if (popover?.hidden) openExcerpt(wrapper);
        else setExcerptOpen(wrapper, false);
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
    const popover = popoverOf(wrapper);
    if (popover?.hidden) openExcerpt(wrapper);
  };

  const handleMouseOut = (event: ReactMouseEvent<HTMLDivElement>) => {
    const wrapper = wrapperOf(event.target as HTMLElement);
    if (!wrapper) return;
    const next = event.relatedTarget as Node | null;
    if (next && wrapper.contains(next)) return;
    if (wrapper.contains(window.document.activeElement)) return;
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
