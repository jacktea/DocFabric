import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  attachExcerptPopovers,
  attachKdocMermaid,
  attachKdocTabs,
  kdocUiLabels,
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
} from "./sitePreview.ts";
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";
import {
  buildPreviewNavTree,
  collectPreviewAncestorKeys,
  type PreviewNavTreeItem,
} from "./previewNavTree.ts";

/** Copy one code block from the shared markup (same affordance as the reader). */
function copyCode(button: HTMLElement) {
  const figure = button.closest(".kdoc-code");
  const code = figure?.querySelector(".kdoc-code-text")?.textContent ?? "";
  if (!code) return;
  void copyTextToClipboard(code).then((ok) => {
    if (!ok) return;
    const copyLabel = button.getAttribute("data-copy-label") ?? "复制代码";
    const copiedLabel = button.getAttribute("data-copied-label") ?? "已复制";
    button.classList.add("copied");
    button.setAttribute("aria-label", copiedLabel);
    button.title = copiedLabel;
    window.setTimeout(() => {
      button.classList.remove("copied");
      button.setAttribute("aria-label", copyLabel);
      button.title = copyLabel;
    }, 1400);
  });
}

/** Toggle collapsed state for one code block in preview mode. */
function toggleCodeCollapse(button: HTMLElement) {
  const figure = button.closest<HTMLElement>(".kdoc-code");
  if (!figure) return;
  const collapsed = figure.getAttribute("data-collapsed") === "true";
  const next = !collapsed;
  if (next) {
    figure.setAttribute("data-collapsed", "true");
  } else {
    figure.removeAttribute("data-collapsed");
  }
  const collapseLabel =
    button.getAttribute("data-collapse-label") ?? "折叠代码块";
  const expandLabel = button.getAttribute("data-expand-label") ?? "展开代码块";
  const label = next ? expandLabel : collapseLabel;
  button.setAttribute("aria-expanded", next ? "false" : "true");
  button.setAttribute("aria-label", label);
  button.title = label;
}

/** Toggle line wrapping for one code block in preview mode. */
function toggleCodeWrap(button: HTMLElement) {
  const figure = button.closest<HTMLElement>(".kdoc-code");
  if (!figure) return;
  const wrapped = figure.getAttribute("data-wrap") === "true";
  const next = !wrapped;
  if (next) {
    figure.setAttribute("data-wrap", "true");
  } else {
    figure.removeAttribute("data-wrap");
  }
  const wrapLabel = button.getAttribute("data-wrap-label") ?? "自动换行";
  const unwrapLabel =
    button.getAttribute("data-unwrap-label") ?? "取消自动换行";
  const label = next ? unwrapLabel : wrapLabel;
  button.setAttribute("aria-pressed", next ? "true" : "false");
  button.setAttribute("aria-label", label);
  button.title = label;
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
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const navTree = useMemo(
    () =>
      buildPreviewNavTree(
        manifest.navigation.find((n) => n.targetLocale === locale)?.items ?? [],
        manifest.documents,
        locale,
      ),
    [manifest.navigation, manifest.documents, locale],
  );

  useEffect(() => {
    const ancestors = collectPreviewAncestorKeys(navTree, document?.route);
    if (ancestors.length === 0) return;
    setCollapsed((prev) => {
      if (!ancestors.some((key) => prev[key])) return prev;
      const next = { ...prev };
      for (const key of ancestors) delete next[key];
      return next;
    });
  }, [navTree, document?.route]);

  const toggleFold = (key: string) => {
    setCollapsed((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = true;
      return next;
    });
  };

  const navigate = (items: PreviewNavTreeItem[]): ReactNode => (
    <ul className="space-y-1.5">
      {items.map((item) => {
        const hasChildren = item.children.length > 0;
        const isExpanded = !collapsed[item.key];
        const childrenId = `${item.key}-children`;
        return (
          <li key={item.key}>
            {item.doc ? (
              <div className="flex items-center justify-between gap-1">
                <a
                  className="min-w-0 flex-1 truncate text-left text-sm underline-offset-4 hover:underline"
                  href={hrefFor(item.doc.route)}
                  aria-current={
                    document?.route === item.doc.route ? "page" : undefined
                  }
                >
                  {item.label}
                </a>
                {hasChildren && (
                  <button
                    type="button"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded text-xs hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                    aria-expanded={isExpanded}
                    aria-controls={childrenId}
                    aria-label={`展开或折叠 ${item.label} 的子文档`}
                    onClick={() => toggleFold(item.key)}
                  >
                    <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
                  </button>
                )}
              </div>
            ) : item.kind === "group" && hasChildren ? (
              <button
                type="button"
                className="flex w-full items-center justify-between gap-1.5 rounded py-0.5 text-left text-sm font-medium hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                aria-expanded={isExpanded}
                aria-controls={childrenId}
                onClick={() => toggleFold(item.key)}
              >
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <span aria-hidden="true" className="shrink-0 text-xs">
                  {isExpanded ? "▾" : "▸"}
                </span>
              </button>
            ) : (
              <span className="text-sm font-medium">{item.label}</span>
            )}
            {hasChildren && isExpanded ? (
              <div id={childrenId} className="mt-1.5 pl-3">
                {navigate(item.children)}
              </div>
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
        const alt =
          pin?.altText !== undefined ? pin.altText : asset.defaultAltText;
        return { src, alt };
      },
      resolveAttachment(blockId) {
        const pin = bindings.assets.find((b) => b.blockId === blockId);
        const asset = manifest.assets.find(
          (a) => a.assetId === pin?.assetId && a.version === pin?.version,
        );
        const href = pin ? resources[pin.assetId] : undefined;
        if (!asset || !href) return null;
        return {
          href,
          ...(asset.name ? { name: asset.name } : {}),
          mediaType: asset.resource.mediaType,
          ...(asset.byteSize !== undefined ? { byteSize: asset.byteSize } : {}),
        };
      },
      resolveDrawing(blockId) {
        const pin = bindings.drawings?.find((b) => b.blockId === blockId);
        if (!pin) return null;
        if (Array.isArray(manifest.drawings)) {
          const entry = manifest.drawings.find(
            (d) => d.drawingId === pin.drawingId && d.version === pin.version,
          );
          if (!entry) return null;
        }
        const src = resources[`drawing:${pin.drawingId}:${pin.version}`];
        if (!src) return null;
        return {
          src,
          ...(pin.title ? { title: pin.title } : {}),
        };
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
        if ((manifest.version !== 2 && manifest.version !== 3) || !document)
          return null;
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
      labels: kdocUiLabels(document.locale.target),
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

  // One shared interaction layer for every marker, identical to the public
  // reader: pointer focus cannot open-then-close on a single tap, hover stays
  // visual, and Escape/outside clicks restore marker focus.
  useEffect(() => {
    const container = article.current;
    if (!container) return;
    return attachExcerptPopovers(container);
  }, [markup]);

  // 横向页签：与公共读者端同源的委托切换行为。
  useEffect(() => {
    const container = article.current;
    if (!container) return;
    return attachKdocTabs(container);
  }, [markup]);

  // Mermaid 扩展图表：浏览器渐进增强渲染。
  useEffect(() => {
    const container = article.current;
    if (!container) return;
    return attachKdocMermaid(container);
  }, [markup]);

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const collapseBtn = target.closest<HTMLElement>("[data-collapse-code]");
    if (collapseBtn) {
      toggleCodeCollapse(collapseBtn);
      return;
    }
    const wrapBtn = target.closest<HTMLElement>("[data-wrap-code]");
    if (wrapBtn) {
      toggleCodeWrap(wrapBtn);
      return;
    }
    const copy = target.closest<HTMLElement>("[data-copy-code]");
    if (copy) {
      copyCode(copy);
      return;
    }
    if (target.closest<HTMLElement>(".kdoc-ref-wrapper")) return;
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
        {navigate(navTree)}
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
              <div className="kdoc-body" onClick={handleClick}>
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
