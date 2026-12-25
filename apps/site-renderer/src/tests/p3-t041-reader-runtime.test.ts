// P3-T041 tests: the reading interactions against a real DOM (spec §4.3).
// Fold controls that never navigate, the TOC scrollspy, `#` heading anchor copy
// and the image lightbox, each exercised through the same functions the page
// script mounts.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { PublicationManifestV3 } from "../types.ts";
import {
  navCollapseStorageKey,
  readerNavTree,
  renderNavTreeHtml,
} from "../lib/navTree.ts";
import {
  mountDocPopovers,
  mountHeadingAnchors,
  mountLightbox,
  mountNavLayout,
  mountNavScroll,
  mountNavToggles,
  mountScrollspy,
} from "../lib/readerInteractions.ts";
import {
  navPanelStorageKey,
  navScrollStorageKey,
  navWidthStorageKey,
} from "../lib/navTree.ts";
import { treePublication } from "./p3-t041-harness.ts";

const KEY = navCollapseStorageKey("/s/tree");

const manifest = (): PublicationManifestV3 =>
  treePublication({ siteId: "site_tree" }).manifest;

const treeHtml = (idPrefix: string): string =>
  renderNavTreeHtml(readerNavTree(manifest(), "en"), {
    idPrefix,
    mountPrefix: "/s/tree",
    currentRoute: "/en/guide/advanced/deep-dive",
    locale: "zh-CN",
  });

const TOC = (variant: "aside" | "drawer"): string => {
  const rows = ["g-overview", "g-install", "g-requirements", "g-checks"]
    .map(
      (id) =>
        `<li class="toc-item"><a href="#${id}" data-toc-id="${id}">${id}</a></li>`,
    )
    .join("");
  return `<ul class="toc-list">${rows}</ul>`;
};

const PAGE = `
<header class="site-header">Tree Docs</header>
<aside id="reader-nav" class="sidebar-left nav-tree" data-nav-scroll>${treeHtml("reader-nav")}</aside>
<div class="nav-resizer" data-nav-resizer role="separator" aria-orientation="vertical" tabindex="0"><span aria-hidden="true"></span></div>
<button type="button" data-nav-panel-toggle aria-controls="reader-nav" aria-expanded="true" aria-label="收起文档目录">收起文档目录</button>
<div id="nav-drawer">${treeHtml("nav-drawer")}</div>
<div class="reader-shell" data-reader-scroll>
<main id="reader-main">
  <article class="article-view">
    <div class="kdoc-body">
      <h2 id="g-overview" class="kdoc-heading kdoc-h2">Overview</h2>
      <h2 id="g-install" class="kdoc-heading kdoc-h2" style="text-align: center">Install <strong>the CLI</strong></h2>
      <h3 id="g-requirements" class="kdoc-heading kdoc-h3">Requirements</h3>
      <h4 id="g-checks" class="kdoc-heading kdoc-h4">Health checks</h4>
      <h5 id="g-notes" class="kdoc-heading kdoc-h5">Not anchored</h5>
      <p id="g-p1">Body text.</p>
      <figure id="g-diagram" class="kdoc-image" data-block-id="g-diagram" style="text-align: center">
        <img class="kdoc-image-img" src="/s/tree/_pub/bld_tree/assets/diagram-v1.png" alt="Three-tier deployment architecture" loading="lazy">
        <figcaption class="kdoc-image-caption">Figure 1. Deployment</figcaption>
      </figure>
      <figure id="g-icon" class="kdoc-image" data-block-id="g-icon">
        <img class="kdoc-image-img" src="/s/tree/_pub/bld_tree/assets/icon-v1.png" alt="" loading="lazy" style="width: 24px; height: 24px">
      </figure>
      <figure id="g-plain" class="kdoc-image" data-block-id="g-plain">
        <img class="kdoc-image-img" src="/s/tree/_pub/bld_tree/assets/plain-v1.png" alt="" loading="lazy">
        <figcaption class="kdoc-image-caption">A caption stands in for the alt</figcaption>
      </figure>
      <div class="kdoc-ref-marker">
        <div class="kdoc-ref-popover-body kdoc-body">
          <h2 id="pop-heading" class="kdoc-heading kdoc-h2">Popover heading</h2>
          <figure class="kdoc-image"><img class="kdoc-image-img" src="/popover.png" alt="popover image"></figure>
        </div>
      </div>
    </div>
  </article>
</main>
<aside class="sidebar-right toc-aside">${TOC("aside")}</aside>
</div>
<div id="toc-drawer" class="toc-drawer"><aside class="sidebar-right toc-drawer">${TOC("drawer")}</aside></div>
<dialog id="reader-lightbox" class="reader-lightbox" aria-labelledby="reader-lightbox-title">
  <span id="reader-lightbox-title" class="reader-lightbox-title sr-only">图片预览</span>
  <div class="reader-lightbox-panel">
    <div class="reader-lightbox-stage" data-lightbox-stage></div>
    <p class="reader-lightbox-caption" data-lightbox-caption hidden></p>
    <button type="button" class="reader-lightbox-close" data-lightbox-close aria-label="关闭（Esc）"></button>
  </div>
</dialog>
<p id="reader-toast" class="reader-toast" role="status"></p>
`;

interface Page {
  window: Window;
  document: Document;
  click(selector: string): void;
  copied: string[];
  failClipboard: boolean;
}

const loadPage = (options: { clipboard?: "ok" | "fail" } = {}): Page => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/guide",
  });
  const document = window.document as unknown as Document;
  document.body.innerHTML = PAGE;
  const page: Page = {
    window,
    document,
    copied: [],
    failClipboard: options.clipboard === "fail",
    click(selector) {
      const target = document.querySelector(selector);
      assert(target, `${selector} exists`);
      target.dispatchEvent(
        new window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    },
  };
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (page.failClipboard) throw new Error("NotAllowedError");
        page.copied.push(text);
      },
    },
  });
  return page;
};

const state = (
  page: Page,
  scope: string,
  nodeId: string,
): [string | null, boolean | null] => {
  const branch = page.document.querySelector(
    `${scope} [data-nav-node="${nodeId}"]`,
  );
  const toggle = branch?.querySelector("[data-nav-toggle]") ?? null;
  const panelId = toggle?.getAttribute("aria-controls") ?? "";
  return [
    toggle?.getAttribute("aria-expanded") ?? null,
    panelId
      ? (page.document.getElementById(panelId)?.hasAttribute("hidden") ?? null)
      : null,
  ];
};

// ---------------------------------------------------------------------------
// Document tree fold controls
// ---------------------------------------------------------------------------

test("a Folder button folds only its own subtree, in both trees, and never navigates", async () => {
  const page = loadPage();
  mountNavToggles(page.document, KEY);
  const button = page.document.querySelector<HTMLElement>(
    '#reader-nav [data-nav-node="start"] > [data-nav-toggle]',
  )!;
  const folder = page.document.querySelector<HTMLElement>(
    '#reader-nav [data-nav-node="concepts"] > [data-nav-toggle]',
  )!;
  assert(button && folder);

  page.click('#reader-nav [data-nav-node="start"] > [data-nav-toggle]');
  assert.deepEqual(state(page, "#reader-nav", "start"), ["false", true]);
  assert.deepEqual(
    state(page, "#nav-drawer", "start"),
    ["false", true],
    "the drawer tree shows the same fold",
  );
  assert.deepEqual(
    state(page, "#reader-nav", "guides"),
    ["true", false],
    "other sections stay open",
  );
  assert.ok(
    page.document.activeElement === button,
    "the fold keeps the focus on its control",
  );
  assert.equal(
    page.window.sessionStorage.getItem(KEY),
    JSON.stringify(["start"]),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    page.window.location.href,
    "https://tree.example.test/s/tree/en/guide",
    "no navigation happened",
  );

  page.click('#reader-nav [data-nav-node="start"] > [data-nav-toggle]');
  assert.deepEqual(state(page, "#reader-nav", "start"), ["true", false]);
  assert.equal(
    page.window.sessionStorage.getItem(KEY),
    null,
    "nothing folded clears the key",
  );

  page.click('#reader-nav [data-nav-node="concepts"] > [data-nav-toggle]');
  assert.deepEqual(state(page, "#reader-nav", "concepts"), ["false", true]);
  assert.deepEqual(
    state(page, "#reader-nav", "start"),
    ["true", false],
    "the parent Folder is untouched",
  );
  assert.ok(page.document.activeElement === folder);
});

test("a parent document's fold button folds its children; the link beside it still opens the page", async () => {
  const page = loadPage();
  mountNavToggles(page.document, KEY);
  const row = page.document.querySelector<HTMLElement>(
    '#reader-nav [data-nav-node="guide"] > .nav-parent-row',
  )!;
  const link = row.querySelector<HTMLAnchorElement>("a.nav-link")!;
  const fold = row.querySelector<HTMLElement>("[data-nav-toggle]")!;
  assert.equal(link.getAttribute("href"), "/s/tree/en/guide");
  assert.equal(link.getAttribute("aria-current"), null);
  assert.equal(fold.getAttribute("aria-label"), "展开或折叠 Guide 的子文档");

  page.click(
    '#reader-nav [data-nav-node="guide"] > .nav-parent-row > [data-nav-toggle]',
  );
  assert.deepEqual(state(page, "#reader-nav", "guide"), ["false", true]);
  assert.deepEqual(state(page, "#nav-drawer", "guide"), ["false", true]);
  assert.deepEqual(state(page, "#reader-nav", "guides"), ["true", false]);
  assert.deepEqual(
    state(page, "#reader-nav", "adv"),
    ["true", false],
    "a nested Folder inside keeps its own state",
  );
  assert.ok(page.document.activeElement === fold);
  assert.equal(
    page.window.sessionStorage.getItem(KEY),
    JSON.stringify(["guide"]),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    page.window.location.href,
    "https://tree.example.test/s/tree/en/guide",
    "folding never leaves the page",
  );

  // The link is a plain link: the fold handler does not claim it.
  const event = new page.window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  }) as unknown as Event;
  link.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);
});

test("folds made in the drawer are remembered in tree order; reopening a Folder drops it from the set", () => {
  const first = loadPage();
  mountNavToggles(first.document, KEY);
  first.click('#nav-drawer [data-nav-node="guides"] > [data-nav-toggle]');
  first.click('#nav-drawer [data-nav-node="adv"] > [data-nav-toggle]');
  first.click('#nav-drawer [data-nav-node="start"] > [data-nav-toggle]');
  first.click('#nav-drawer [data-nav-node="adv"] > [data-nav-toggle]');
  assert.equal(
    first.window.sessionStorage.getItem(KEY),
    JSON.stringify(["start", "guides"]),
    "folded in tree order; the Folder opened again is gone",
  );
});

test("the tree remembers its scroll offset on scroll, a link click and pagehide", async () => {
  const page = loadPage();
  const { document, window } = page;
  const nav = document.querySelector<HTMLElement>("[data-nav-scroll]");
  assert(nav);
  Object.defineProperty(nav, "scrollHeight", {
    configurable: true,
    value: 1200,
  });
  Object.defineProperty(nav, "clientHeight", {
    configurable: true,
    value: 400,
  });
  const key = navScrollStorageKey("/s/tree");
  mountNavScroll(document, key);

  nav.scrollTop = 140;
  nav.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(
    window.sessionStorage.getItem(key),
    "140",
    "a scroll (after one frame) is remembered",
  );

  nav.scrollTop = 260;
  const link = document.querySelector<HTMLAnchorElement>(
    "#reader-nav a.nav-link[href]",
  );
  assert(link);
  link.addEventListener("click", (event) => event.preventDefault(), {
    once: true,
  });
  page.click("#reader-nav a.nav-link[href]");
  assert.equal(
    window.sessionStorage.getItem(key),
    "260",
    "a link click saves the offset before navigation",
  );

  nav.scrollTop = 320;
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(
    window.sessionStorage.getItem(key),
    "320",
    "pagehide saves the current offset",
  );
});

interface Geometry {
  headerBottom: number;
  tops: Record<string, number>;
  scrollY: number;
  innerHeight: number;
  scrollHeight: number;
}

const setGeometry = (page: Page, geometry: Geometry): void => {
  const rect = (top: number): DOMRect =>
    ({
      top,
      bottom: top + 30,
      left: 0,
      right: 300,
      width: 300,
      height: 30,
      x: 0,
      y: top,
    }) as DOMRect;
  const header = page.document.querySelector(".site-header");
  if (header)
    header.getBoundingClientRect = () => rect(geometry.headerBottom - 30);
  for (const [id, top] of Object.entries(geometry.tops)) {
    const heading = page.document.getElementById(id);
    if (heading) heading.getBoundingClientRect = () => rect(top);
  }
  Object.defineProperty(page.window, "scrollY", {
    configurable: true,
    writable: true,
    value: geometry.scrollY,
  });
  Object.defineProperty(page.window, "innerHeight", {
    configurable: true,
    writable: true,
    value: geometry.innerHeight,
  });
  Object.defineProperty(page.document.documentElement, "scrollHeight", {
    configurable: true,
    value: geometry.scrollHeight,
  });
  // The scrollspy reads the shell (data-reader-scroll) as the page scroller;
  // the same numbers drive both surfaces so the window fallback stays honest.
  const scroller = page.document.querySelector<HTMLElement>(
    "[data-reader-scroll]",
  );
  if (scroller) {
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      value: geometry.scrollY,
    });
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      value: geometry.innerHeight,
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      value: geometry.scrollHeight,
    });
  }
};

const activeIds = (page: Page, scope: string): string[] =>
  [...page.document.querySelectorAll(`${scope} [data-toc-id]`)]
    .filter((link) => link.classList.contains("is-active"))
    .map((link) => link.getAttribute("data-toc-id") ?? "");

test("the scrollspy marks the last heading above the header line, in the aside and the drawer", () => {
  const page = loadPage();
  const spy = mountScrollspy(page.document);
  assert(spy);

  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": -200,
      "g-install": -50,
      "g-requirements": 300,
      "g-checks": 700,
    },
    scrollY: 300,
    innerHeight: 800,
    scrollHeight: 2000,
  });
  spy.update();
  assert.deepEqual(activeIds(page, ".toc-aside"), ["g-install"]);
  assert.deepEqual(activeIds(page, ".toc-drawer"), ["g-install"]);
  const active = page.document.querySelector(
    '.toc-aside [data-toc-id="g-install"]',
  );
  assert.equal(active?.getAttribute("aria-current"), "location");
  assert(
    active?.closest(".toc-item")?.classList.contains("is-active"),
    "the row carries the class for the indicator",
  );
  assert.equal(
    page.document.querySelectorAll('[aria-current="location"]').length,
    2,
    "one per TOC copy",
  );
  assert.equal(
    page.document
      .querySelector('.toc-aside [data-toc-id="g-overview"]')
      ?.hasAttribute("aria-current"),
    false,
  );

  spy.update();
  assert.deepEqual(
    activeIds(page, ".toc-aside"),
    ["g-install"],
    "recomputing is stable",
  );

  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": -900,
      "g-install": -700,
      "g-requirements": -300,
      "g-checks": 40,
    },
    scrollY: 1000,
    innerHeight: 800,
    scrollHeight: 2000,
  });
  spy.update();
  assert.deepEqual(
    activeIds(page, ".toc-aside"),
    ["g-checks"],
    "40px is above the 57px header + 24px line",
  );

  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": -900,
      "g-install": -700,
      "g-requirements": -300,
      "g-checks": 120,
    },
    scrollY: 920,
    innerHeight: 800,
    scrollHeight: 2000,
  });
  spy.update();
  assert.deepEqual(
    activeIds(page, ".toc-aside"),
    ["g-requirements"],
    "120px is below it",
  );
  spy.dispose();
});

test("nothing is active at the top, the last section counts at the end of a scrollable page", () => {
  const page = loadPage();
  const spy = mountScrollspy(page.document)!;

  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": 400,
      "g-install": 900,
      "g-requirements": 1500,
      "g-checks": 2100,
    },
    scrollY: 0,
    innerHeight: 800,
    scrollHeight: 2400,
  });
  spy.update();
  assert.deepEqual(
    activeIds(page, ".toc-aside"),
    [],
    "above the first heading no section is current",
  );

  // A last section shorter than one screen never reaches the line.
  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": -1900,
      "g-install": -1400,
      "g-requirements": -800,
      "g-checks": 500,
    },
    scrollY: 1600,
    innerHeight: 800,
    scrollHeight: 2400,
  });
  spy.update();
  assert.deepEqual(activeIds(page, ".toc-aside"), ["g-checks"]);

  // A page that cannot scroll has no "end": the top rule stands.
  setGeometry(page, {
    headerBottom: 57,
    tops: {
      "g-overview": 400,
      "g-install": 900,
      "g-requirements": 1500,
      "g-checks": 2100,
    },
    scrollY: 0,
    innerHeight: 800,
    scrollHeight: 800,
  });
  spy.update();
  assert.deepEqual(activeIds(page, ".toc-aside"), []);
  spy.dispose();
});

test("without a sticky header the line sits 24px from the top; a page without TOC mounts nothing", () => {
  const page = loadPage();
  page.document.querySelector(".site-header")?.remove();
  const spy = mountScrollspy(page.document)!;
  setGeometry(page, {
    headerBottom: 0,
    tops: {
      "g-overview": 10,
      "g-install": 25,
      "g-requirements": 100,
      "g-checks": 300,
    },
    scrollY: 0,
    innerHeight: 800,
    scrollHeight: 2400,
  });
  spy.update();
  assert.deepEqual(activeIds(page, ".toc-aside"), ["g-overview"]);
  spy.dispose();

  const bare = loadPage();
  bare.document
    .querySelectorAll("[data-toc-id]")
    .forEach((link) => link.removeAttribute("data-toc-id"));
  assert.equal(mountScrollspy(bare.document), null);
});

// ---------------------------------------------------------------------------
// `#` heading anchor copy
// ---------------------------------------------------------------------------

test("every h2–h4 of the article gets a `#` control; h5 and excerpt popovers do not", () => {
  const page = loadPage();
  mountHeadingAnchors(page.document, "zh-CN");
  const anchors = [...page.document.querySelectorAll("[data-copy-anchor]")];
  assert.deepEqual(
    anchors.map((button) => button.parentElement?.id),
    ["g-overview", "g-install", "g-requirements", "g-checks"],
  );
  assert.ok(
    page.document.querySelector("#g-notes [data-copy-anchor]") === null,
  );
  assert.ok(
    page.document.querySelector("#pop-heading [data-copy-anchor]") === null,
  );
  for (const id of ["g-overview", "g-install", "g-requirements", "g-checks"]) {
    const heading = page.document.getElementById(id);
    assert(heading?.classList.contains("has-anchor"));
    assert.equal(
      heading?.querySelector(".anchor-copy-btn")?.getAttribute("aria-label"),
      `复制章节链接：${heading?.querySelector(".kdoc-heading-text")?.textContent?.trim()}`,
    );
    assert.equal(
      heading?.querySelector(".anchor-copy-glyph")?.getAttribute("aria-hidden"),
      "true",
      "the glyph is decoration; the label names the action",
    );
  }
  const install = page.document.getElementById("g-install");
  assert.equal(
    install?.textContent,
    "Install the CLI#",
    "the authored text is kept",
  );
  assert.equal(
    install?.querySelector(".kdoc-heading-text strong")?.textContent,
    "the CLI",
    "inline marks survive the wrap",
  );
  assert.equal(
    install?.style.justifyContent,
    "center",
    "an authored centered heading stays centered",
  );
  assert.equal(
    page.document.getElementById("g-overview")?.style.justifyContent,
    "flex-start",
  );

  mountHeadingAnchors(page.document, "zh-CN");
  assert.equal(
    page.document.querySelectorAll("[data-copy-anchor]").length,
    4,
    "mounting twice adds nothing",
  );
});

test("the `#` control copies the full URL with the block anchor and announces it", async () => {
  const page = loadPage();
  mountHeadingAnchors(page.document, "zh-CN");
  page.click("#g-requirements [data-copy-anchor]");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(page.copied, [
    "https://tree.example.test/s/tree/en/guide#g-requirements",
  ]);
  const toast = page.document.getElementById("reader-toast");
  assert.equal(toast?.getAttribute("role"), "status");
  assert.equal(toast?.textContent, "已复制章节链接");
  assert(toast?.classList.contains("is-visible"));
  const button = page.document.querySelector(
    "#g-requirements [data-copy-anchor]",
  );
  assert(button?.classList.contains("copied"));
  assert.equal(button?.querySelector(".anchor-copy-glyph")?.textContent, "✓");
  assert.equal(page.window.location.hash, "", "copying does not move the page");
});

test("a refused clipboard is reported honestly instead of pretending to copy", async () => {
  const page = loadPage({ clipboard: "fail" });
  mountHeadingAnchors(page.document, "zh-CN");
  page.click("#g-overview [data-copy-anchor]");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(page.copied, []);
  assert.equal(
    page.document.getElementById("reader-toast")?.textContent,
    "复制失败，请从地址栏手动复制链接",
  );
  const button = page.document.querySelector("#g-overview [data-copy-anchor]");
  assert.equal(button?.classList.contains("copied"), false);
  assert.equal(button?.querySelector(".anchor-copy-glyph")?.textContent, "#");
  assert.ok(
    page.document.querySelector("textarea.reader-copy-fallback") === null,
    "the fallback textarea is removed again",
  );
});

// ---------------------------------------------------------------------------
// Image lightbox
// ---------------------------------------------------------------------------

test("body images become zoom triggers; an icon-sized image and excerpt popovers do not", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const triggers = [...page.document.querySelectorAll("[data-lightbox-open]")];
  assert.deepEqual(
    triggers.map((trigger) => trigger.closest("figure")?.id),
    ["g-diagram", "g-plain"],
  );
  assert.equal(
    page.document
      .querySelector("#g-diagram [data-lightbox-open]")
      ?.getAttribute("aria-label"),
    "放大图片：Three-tier deployment architecture，点击放大",
  );
  assert.equal(
    page.document
      .querySelector("#g-plain [data-lightbox-open]")
      ?.getAttribute("aria-label"),
    "放大图片：A caption stands in for the alt，点击放大",
    "the caption names an image without AltText",
  );
  assert.ok(
    page.document.querySelector("#g-icon [data-lightbox-open]") === null,
    "an authored 24px icon is decoration",
  );
  assert.ok(
    page.document.querySelector(
      ".kdoc-ref-popover-body [data-lightbox-open]",
    ) === null,
  );
  assert.equal(
    page.document
      .querySelector("#g-diagram [data-lightbox-open] img.kdoc-image-img")
      ?.getAttribute("src"),
    "/s/tree/_pub/bld_tree/assets/diagram-v1.png",
    "the published image keeps its source",
  );
  assert.equal(
    page.document.querySelector("#g-diagram .kdoc-image-caption")?.textContent,
    "Figure 1. Deployment",
    "the caption stays outside the trigger",
  );
  mountLightbox(page.document, "zh-CN");
  assert.equal(
    page.document.querySelectorAll("[data-lightbox-open]").length,
    2,
    "mounting twice wraps nothing twice",
  );
});

test("the lightbox shows the enlarged image with its AltText; Escape, backdrop and the button close it", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  const trigger = page.document.querySelector<HTMLElement>(
    "#g-diagram [data-lightbox-open]",
  )!;
  const closeButton = page.document.querySelector<HTMLElement>(
    "[data-lightbox-close]",
  )!;
  assert.equal(dialog.open, false);

  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(dialog.open, true);
  const enlarged = dialog.querySelector<HTMLImageElement>(
    "[data-lightbox-stage] img",
  );
  assert.equal(
    enlarged?.getAttribute("src"),
    "https://tree.example.test/s/tree/_pub/bld_tree/assets/diagram-v1.png",
  );
  assert.equal(enlarged?.alt, "Three-tier deployment architecture");
  assert.equal(
    page.document.getElementById("reader-lightbox-title")?.textContent,
    "Three-tier deployment architecture",
  );
  const caption = dialog.querySelector<HTMLElement>("[data-lightbox-caption]");
  assert.equal(caption?.textContent, "Three-tier deployment architecture");
  assert.equal(caption?.hasAttribute("hidden"), false);
  assert.ok(
    page.document.activeElement === closeButton,
    "focus moves into the dialog",
  );
  assert.equal(
    page.document.documentElement.style.overflow,
    "hidden",
    "the page does not scroll behind it",
  );

  // Escape arrives as the dialog's cancel event.
  dialog.dispatchEvent(
    new page.window.Event("cancel", { cancelable: true }) as unknown as Event,
  );
  assert.equal(dialog.open, false);
  assert.ok(
    page.document.activeElement === trigger,
    "focus returns to the trigger",
  );
  assert.ok(
    dialog.querySelector("[data-lightbox-stage] img") === null,
    "the enlarged copy is dropped",
  );
  assert.equal(
    page.document.documentElement.style.overflow,
    "",
    "the page scrolls again",
  );

  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(dialog.open, true);
  dialog.dispatchEvent(
    new page.window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(dialog.open, false, "a click on the backdrop closes");
  assert.ok(page.document.activeElement === trigger);

  page.click("#g-diagram [data-lightbox-open]");
  page.click("[data-lightbox-close]");
  assert.equal(dialog.open, false, "the close button closes");
  assert.ok(page.document.activeElement === trigger);
  assert.equal(page.document.documentElement.style.overflow, "");
});

test("a click inside the lightbox card does not close it; an image without AltText gets a neutral title", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  page.click("#g-plain [data-lightbox-open]");
  assert.equal(dialog.open, true);
  dialog.querySelector("[data-lightbox-stage] img")?.dispatchEvent(
    new page.window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(
    dialog.open,
    true,
    "clicking the image itself keeps the lightbox",
  );

  dialog.dispatchEvent(
    new page.window.Event("cancel", { cancelable: true }) as unknown as Event,
  );
  assert.equal(dialog.open, false);

  // An image published without AltText and without a caption is still content.
  const noAlt = page.document.createElement("img");
  noAlt.className = "kdoc-image-img";
  noAlt.alt = "";
  noAlt.src = "/s/tree/_pub/bld_tree/assets/untitled-v1.png";
  const figure = page.document.createElement("figure");
  figure.className = "kdoc-image";
  figure.appendChild(noAlt);
  page.document.querySelector(".kdoc-body")?.appendChild(figure);
  mountLightbox(page.document, "zh-CN");
  const triggers = page.document.querySelectorAll<HTMLElement>(
    "[data-lightbox-open]",
  );
  assert.equal(triggers.length, 3);
  assert.equal(
    triggers[2].getAttribute("aria-label"),
    "放大图片：图片，点击放大",
  );
  triggers[2].dispatchEvent(
    new page.window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(dialog.open, true);
  assert.equal(
    page.document.getElementById("reader-lightbox-title")?.textContent,
    "图片预览",
  );
  assert.equal(
    dialog
      .querySelector<HTMLElement>("[data-lightbox-caption]")
      ?.hasAttribute("hidden"),
    true,
    "no AltText: no empty caption row",
  );
});

test("the gallery walks all page images by controls, thumbnails and arrow keys", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const { document, window } = page;
  const dialog = document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  const counter = () =>
    dialog.querySelector("[data-lightbox-counter]")?.textContent;
  const stageSrc = () =>
    dialog
      .querySelector<HTMLImageElement>("[data-lightbox-stage] img")
      ?.getAttribute("src");
  const key = (name: string): void => {
    document.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: name,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    );
  };

  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(counter(), "1 / 2");
  assert.equal(
    dialog.querySelector("[data-lightbox-prev]")?.hasAttribute("disabled"),
    true,
  );
  const thumbs = dialog.querySelector<HTMLElement>("[data-lightbox-thumbs]")!;
  assert.equal(thumbs.hasAttribute("hidden"), false);
  assert.equal(thumbs.children.length, 2);
  assert.equal(thumbs.children[0]?.classList.contains("is-current"), true);
  // The breadcrumb follows the anchored headings above the figure.
  assert.deepEqual(
    [...dialog.querySelectorAll("[data-lightbox-crumb]")].map(
      (crumb) => crumb.textContent,
    ),
    ["Install the CLI", "Requirements", "Health checks", "Not anchored"],
  );
  assert.equal(
    dialog.querySelector("[data-lightbox-crumb]")?.getAttribute("aria-label"),
    "滚动到章节：Install the CLI",
  );

  page.click("[data-lightbox-next]");
  assert.equal(
    stageSrc(),
    "https://tree.example.test/s/tree/_pub/bld_tree/assets/plain-v1.png",
  );
  assert.equal(counter(), "2 / 2");
  assert.equal(
    dialog.querySelector("[data-lightbox-next]")?.hasAttribute("disabled"),
    true,
  );
  assert.equal(thumbs.children[1]?.classList.contains("is-current"), true);
  assert.equal(
    document.getElementById("reader-lightbox-title")?.textContent,
    "A caption stands in for the alt",
    "without AltText the caption names the image",
  );

  key("ArrowLeft");
  assert.equal(counter(), "1 / 2");
  assert.equal(
    stageSrc(),
    "https://tree.example.test/s/tree/_pub/bld_tree/assets/diagram-v1.png",
  );
  key("ArrowRight");
  assert.equal(counter(), "2 / 2");

  page.click('[data-lightbox-thumb="0"]');
  assert.equal(counter(), "1 / 2");
  assert.equal(thumbs.children[0]?.classList.contains("is-current"), true);

  // A crumb closes the gallery and scrolls to its heading.
  dialog.querySelector<HTMLElement>("[data-lightbox-crumb]")?.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(dialog.open, false, "a breadcrumb click closes the gallery");
});

test("the gallery zooms, rotates and resets through the controls", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  const scale = () =>
    dialog.querySelector("[data-lightbox-scale]")?.textContent;
  page.click("#g-diagram [data-lightbox-open]");
  const image = dialog.querySelector<HTMLElement>("[data-lightbox-stage] img")!;
  assert.equal(image.style.transform.includes("rotate(0deg)"), true);

  page.click("[data-lightbox-rotate]");
  assert.equal(image.style.transform.includes("rotate(90deg)"), true);
  page.click("[data-lightbox-rotate]");
  assert.equal(image.style.transform.includes("rotate(180deg)"), true);

  page.click("[data-lightbox-zoom-in]");
  assert.equal(scale(), "135%");
  assert.equal(
    image.style.transform.includes("rotate(180deg)"),
    true,
    "zooming keeps the rotation",
  );
  page.click("[data-lightbox-zoom-out]");
  assert.equal(scale(), "100%");

  page.click("[data-lightbox-fit]");
  assert.equal(scale(), "100%");
  assert.equal(
    image.style.transform,
    "translate(0px, 0px) scale(1) rotate(0deg)",
    "fit resets translation, scale and rotation",
  );

  page.click("[data-lightbox-zoom-in]");
  page.click("[data-lightbox-scale]");
  assert.equal(scale(), "100%", "the percentage readout doubles as fit");
  page.click("[data-lightbox-zoom-in]");
  page.click("[data-lightbox-actual]");
  assert.equal(scale(), "100%", "1:1 restarts at the natural rectangle");
});

test("the stage background closes the gallery, the image itself does not", () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN");
  const { window } = page;
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  const stage = dialog.querySelector<HTMLElement>("[data-lightbox-stage]")!;
  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(dialog.open, true);
  stage.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(dialog.open, false, "a stage-background click closes");

  page.click("#g-diagram [data-lightbox-open]");
  dialog.querySelector("[data-lightbox-stage] img")?.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(dialog.open, true, "a click on the enlarged image keeps it");
  dialog.dispatchEvent(
    new window.Event("cancel", { cancelable: true }) as unknown as Event,
  );
  assert.equal(dialog.open, false);
});

test("a single image hides the filmstrip chrome", () => {
  const page = loadPage();
  page.document.querySelector("#g-plain")?.remove();
  mountLightbox(page.document, "zh-CN");
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(
    dialog.querySelector("[data-lightbox-counter]")?.textContent,
    "1 / 1",
  );
  assert.equal(
    dialog.querySelector("[data-lightbox-thumbs]")?.hasAttribute("hidden"),
    true,
    "one image: no thumbnail strip",
  );
  assert.equal(
    dialog.querySelector("[data-lightbox-prev]")?.hasAttribute("disabled"),
    true,
  );
  assert.equal(
    dialog.querySelector("[data-lightbox-next]")?.hasAttribute("disabled"),
    true,
  );
});

test("the gallery chrome fades away while idle and returns on input", async () => {
  const page = loadPage();
  mountLightbox(page.document, "zh-CN", { idleMs: 30 });
  const { window } = page;
  const dialog = page.document.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement;
  page.click("#g-diagram [data-lightbox-open]");
  assert.equal(dialog.classList.contains("reader-lightbox--idle"), false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(dialog.classList.contains("reader-lightbox--idle"), true);
  dialog.dispatchEvent(
    new window.MouseEvent("mousedown", { bubbles: true }) as unknown as Event,
  );
  assert.equal(
    dialog.classList.contains("reader-lightbox--idle"),
    false,
    "any input brings the chrome back",
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(dialog.classList.contains("reader-lightbox--idle"), true);
  dialog.dispatchEvent(
    new window.Event("cancel", { cancelable: true }) as unknown as Event,
  );
  assert.equal(
    dialog.classList.contains("reader-lightbox--idle"),
    false,
    "closing clears the idle state",
  );
});

test("the desktop sidebar resizes by pointer and keyboard, and the header collapses it", () => {
  const page = loadPage();
  const { document, window } = page;
  const resizer = document.querySelector<HTMLElement>("[data-nav-resizer]");
  const toggle = document.querySelector<HTMLElement>("[data-nav-panel-toggle]");
  assert(resizer && toggle);
  const controller = mountNavLayout(document, {
    scope: "/s/tree",
    locale: "zh-CN",
  });
  assert(controller, "the desktop tree mounts the layout controller");
  assert.equal(controller.width(), 260, "no stored width: template default");
  assert.equal(resizer.getAttribute("aria-valuenow"), "260");

  const pointer = (type: string, clientX: number): void => {
    resizer.dispatchEvent(
      new window.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
      }) as unknown as Event,
    );
  };
  pointer("pointerdown", 300);
  assert.equal(resizer.getAttribute("data-dragging"), "true");
  pointer("pointermove", 380);
  pointer("pointerup", 380);
  assert.equal(controller.width(), 340);
  assert.equal(
    document.documentElement.style.getPropertyValue("--reader-nav-w"),
    "340px",
  );
  assert.equal(
    window.localStorage.getItem(navWidthStorageKey("/s/tree")),
    "340",
  );
  assert.equal(resizer.hasAttribute("data-dragging"), false);

  resizer.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(controller.width(), 356, "arrow keys nudge by 16px");
  resizer.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "Home",
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(controller.width(), 200, "Home jumps to the minimum");
  resizer.dispatchEvent(
    new window.MouseEvent("dblclick", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(controller.width(), 260, "double-click restores the template");

  toggle.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(controller.collapsed(), true);
  assert.equal(
    document.documentElement.getAttribute("data-nav-collapsed"),
    "true",
  );
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-label"), "展开文档目录");
  assert.equal(
    window.localStorage.getItem(navPanelStorageKey("/s/tree")),
    "true",
  );

  toggle.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(controller.collapsed(), false);
  assert.equal(toggle.getAttribute("aria-label"), "收起文档目录");
  controller.dispose();
});

test("reader-figure-trigger preserves figure text-align instead of forcing UA button centering", () => {
  const interactionsCss = fs.readFileSync(
    new URL("../styles/interactions.css", import.meta.url),
    "utf8",
  );
  assert.match(
    interactionsCss,
    /\.reader-figure-trigger\s*\{[^}]*display:\s*inline-block;[^}]*text-align:\s*inherit;/,
  );
});

test("mountDocPopovers enforces toggle, mutual exclusion, menu close, outside click and Escape focus return", () => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/board",
  });
  const document = window.document as unknown as Document;
  document.body.innerHTML = `
    <div class="doc-subheader">
      <div class="doc-popover-root" data-doc-popover-root>
        <button type="button" id="dl-btn" data-doc-popover-toggle aria-expanded="false" aria-controls="dl-panel">Download</button>
        <div id="dl-panel" data-doc-popover-panel hidden>
          <a href="/board.svg" id="dl-svg" class="doc-action-menu-item">Download SVG</a>
        </div>
      </div>
      <div class="doc-popover-root" data-doc-popover-root>
        <button type="button" id="info-btn" data-doc-popover-toggle aria-expanded="false" aria-controls="info-panel">Info</button>
        <div id="info-panel" data-doc-popover-panel hidden>Board details</div>
      </div>
      <div id="outside">Outside</div>
    </div>
  `;
  mountDocPopovers(document);
  const dlBtn = document.getElementById("dl-btn")!;
  const dlPanel = document.getElementById("dl-panel")!;
  const dlSvg = document.getElementById("dl-svg")!;
  const infoBtn = document.getElementById("info-btn")!;
  const infoPanel = document.getElementById("info-panel")!;
  const outside = document.getElementById("outside")!;

  const click = (el: Element): void => {
    el.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    );
  };

  click(dlBtn);
  assert.equal(dlBtn.getAttribute("aria-expanded"), "true");
  assert.equal(dlPanel.hasAttribute("hidden"), false);

  // Opening a sibling popover closes the first one.
  click(infoBtn);
  assert.equal(dlBtn.getAttribute("aria-expanded"), "false");
  assert.equal(dlPanel.hasAttribute("hidden"), true);
  assert.equal(infoBtn.getAttribute("aria-expanded"), "true");
  assert.equal(infoPanel.hasAttribute("hidden"), false);

  // Escape closes the open popover and restores focus to its toggle.
  document.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  assert.equal(infoBtn.getAttribute("aria-expanded"), "false");
  assert.equal(infoPanel.hasAttribute("hidden"), true);
  assert.ok(document.activeElement === infoBtn);

  // Outside click closes an open popover.
  click(dlBtn);
  assert.equal(dlPanel.hasAttribute("hidden"), false);
  click(outside);
  assert.equal(dlPanel.hasAttribute("hidden"), true);
  assert.equal(dlBtn.getAttribute("aria-expanded"), "false");

  // Menu item click auto-closes without preventing default navigation/download.
  click(dlBtn);
  const itemEv = new window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  }) as unknown as Event;
  dlSvg.dispatchEvent(itemEv);
  assert.equal(itemEv.defaultPrevented, false);
  assert.equal(dlPanel.hasAttribute("hidden"), true);
});

test("scrollspy activation line respects .doc-subheader bottom edge", () => {
  const page = loadPage();
  const subheader = page.document.createElement("div");
  subheader.className = "doc-subheader";
  const rect = (top: number, bottom: number): DOMRect =>
    ({
      top,
      bottom,
      left: 0,
      right: 300,
      width: 300,
      height: bottom - top,
      x: 0,
      y: top,
    }) as DOMRect;
  subheader.getBoundingClientRect = () => rect(48, 92);
  page.document.body.appendChild(subheader);

  const spy = mountScrollspy(page.document)!;
  setGeometry(page, {
    headerBottom: 48,
    tops: {
      "g-overview": 100, // <= 92 + 24 (116) -> active under subheader
      "g-install": 200,
      "g-requirements": 400,
      "g-checks": 700,
    },
    scrollY: 120,
    innerHeight: 800,
    scrollHeight: 2000,
  });
  spy.update();
  assert.deepEqual(activeIds(page, ".toc-aside"), ["g-overview"]);
  spy.dispose();
});
