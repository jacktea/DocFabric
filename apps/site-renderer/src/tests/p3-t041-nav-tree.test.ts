// P3-T041 tests: the collapsible document tree (ADR-058 §D6.1, spec §4.1).
// Folder only folds, a parent document opens AND folds, the active page's
// ancestors are always expanded, and the per-Site session state is restored
// by the very function the page serializes inline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { PublicationManifestV3 } from "../types.ts";
import {
  NAV_COLLAPSED_MAX_IDS,
  NAV_WIDTH_MAX,
  NAV_WIDTH_MIN,
  activeAncestorIds,
  effectiveCollapsedIds,
  navCollapseStorageKey,
  navPanelStorageKey,
  navScrollStorageKey,
  navWidthStorageKey,
  restoreNavScroll,
  parseCollapsedIds,
  readerNavTree,
  renderNavTreeHtml,
  restoreNavCollapse,
  restoreNavLayout,
  unavailableTitle,
} from "../lib/navTree.ts";
import { treePublication } from "./p3-t041-harness.ts";

const manifest = (): PublicationManifestV3 =>
  treePublication({ siteId: "site_tree" }).manifest;

const renderBoth = (
  source: PublicationManifestV3,
  route: string | null,
  locale = "zh-CN",
) => {
  const tree = readerNavTree(source, "en");
  const desktop = renderNavTreeHtml(tree, {
    idPrefix: "reader-nav",
    mountPrefix: "/s/tree",
    currentRoute: route,
    locale,
  });
  const drawer = renderNavTreeHtml(tree, {
    idPrefix: "nav-drawer",
    mountPrefix: "/s/tree",
    currentRoute: route,
    locale,
  });
  return { tree, desktop, drawer };
};

const panelIds = (html: string): string[] =>
  [...html.matchAll(/<ul class="nav-(?:list|children)" id="([^"]+)"/g)].map(
    (match) => match[1],
  );

const controlIds = (html: string): string[] =>
  [...html.matchAll(/aria-controls="([^"]+)"/g)].map((match) => match[1]);

test("readerNavTree keeps Folders nested and drops a Folder without children", () => {
  const sections = readerNavTree(manifest(), "en");
  assert.deepEqual(
    sections.map((section) => [section.id, section.label]),
    [
      ["root", null],
      ["start", "Get started"],
      ["guides", "User Guide"],
    ],
    "the implicit root section comes first; the empty Folder is gone",
  );
  const start = sections[1];
  assert.deepEqual(
    start.children.map((child) => [child.kind, child.id]),
    [
      ["page", "intro"],
      ["folder", "concepts"],
    ],
    "a Folder inside a top-level group stays inside it",
  );
  assert.deepEqual(
    sections[2].children[0]?.children.map((child) => [child.kind, child.id]),
    [
      ["page", "guide-child"],
      ["folder", "adv"],
      ["page", "guide-retired"],
      ["page", "faq-entry"],
    ],
    "a parent page keeps Folders and pages as its own children",
  );
  assert.deepEqual(
    readerNavTree(manifest(), "zh-CN").map((section) => section.id),
    ["start", "guides"],
    "another Locale has its own tree and no root section",
  );
  assert.deepEqual(readerNavTree(manifest(), "fr"), []);
});

test("only a published document target becomes a route; other targets say why", () => {
  const guides = readerNavTree(manifest(), "en")[2];
  assert(guides);
  const parent = guides.children[0];
  assert(parent && parent.kind === "page");
  assert.equal(parent.route, "/en/guide");
  const byId = new Map(parent.children.map((child) => [child.id, child]));
  const retired = byId.get("guide-retired");
  const faq = byId.get("faq-entry");
  assert(retired && retired.kind === "page" && retired.route === null);
  assert.equal(retired.targetKind, undefined);
  assert(faq && faq.kind === "page" && faq.route === null);
  assert.equal(faq.targetKind, "faq");
  assert.equal(unavailableTitle("faq", "zh-CN"), "请通过站点 FAQ 导航进入");
  assert.equal(unavailableTitle("api", "zh-CN"), "请通过站点 API 参考导航进入");
  assert.equal(unavailableTitle(undefined, "zh-CN"), "内容未包含在当前发布中");
  // The tree chrome follows the shell Locale of the page it is rendered on.
  assert.equal(
    unavailableTitle("faq", "en"),
    "Open FAQ entries from the site FAQ page",
  );
  assert.equal(
    unavailableTitle("api", "en"),
    "Open API definitions from the site API reference",
  );
  assert.equal(
    unavailableTitle(undefined, "en"),
    "Not included in this publication",
  );
});

test("a Folder is one full-row button that folds and never a link", () => {
  const { desktop } = renderBoth(manifest(), null);
  const section =
    /<div class="nav-section"[^>]*data-nav-node="start"[^>]*>([\s\S]*?)<ul class="nav-list"/.exec(
      desktop,
    )?.[1];
  assert(section, "the top-level group renders as a section");
  assert.match(
    section,
    /^<button type="button" class="nav-group-toggle" data-nav-toggle aria-expanded="true" aria-controls="reader-nav-s1" title="Get started">/,
  );
  assert.match(section, /<span class="nav-toggle-label">Get started<\/span>/);
  assert.doesNotMatch(section, /<a[\s>]/, "a Folder header is not a link");
  const folder =
    /<li class="nav-tree-item nav-folder" data-nav-node="concepts">([\s\S]*?)<ul /.exec(
      desktop,
    )?.[1];
  assert(folder, "the nested Folder renders as a Folder item");
  assert.match(
    folder,
    /^<button type="button" class="nav-group-toggle" data-nav-toggle aria-expanded="true" aria-controls="reader-nav-s1-1" title="Core concepts">/,
  );
  assert.match(folder, /Core concepts/);
  assert.doesNotMatch(
    folder,
    /<a[\s>]/,
    "a nested Folder is not a link either",
  );
});

test("a parent document is a link plus its own fold button; a leaf is only a link", () => {
  const { desktop } = renderBoth(manifest(), "/en/guide");
  const parent =
    /<li class="nav-tree-item nav-page-item nav-parent" data-nav-node="guide">\s*<div class="nav-parent-row">([\s\S]*?)<\/div>/.exec(
      desktop,
    )?.[1];
  assert(parent, "the parent document renders a two-control row");
  assert.match(
    parent,
    /^<a href="\/s\/tree\/en\/guide" class="nav-link active" aria-current="page" title="Guide"><span class="nav-item-icon" data-nav-icon="document" aria-hidden="true"><svg[\s\S]*?<\/svg><\/span><span class="nav-label">Guide<\/span><\/a><button type="button" class="nav-branch-toggle" data-nav-toggle aria-expanded="true" aria-controls="reader-nav-s2-0" aria-label="展开或折叠 Guide 的子文档"><span class="nav-chevron" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" focusable="false"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><\/path><\/svg><\/span><\/button>$/,
    "the link opens the page; the separate button only names the fold action",
  );
  assert.match(
    desktop,
    /<li class="nav-tree-item nav-page-item"><a href="\/s\/tree\/en\/intro" class="nav-link" title="Introduction"><span class="nav-item-icon" data-nav-icon="document" aria-hidden="true"><svg[\s\S]*?<\/svg><\/span><span class="nav-label">Introduction<\/span><\/a><\/li>/,
    "a leaf document has a link and no fold control",
  );
  const retiredRow =
    /<div class="nav-parent-row">(<span class="nav-page-unavailable"[^>]*>[\s\S]*?<\/span><\/span>)/.exec(
      desktop,
    )?.[1];
  assert(
    retiredRow,
    "an unpublished parent keeps its state instead of a dead link",
  );
  assert.match(retiredRow, /title="内容未包含在当前发布中"/);
  assert.match(
    desktop,
    /title="请通过站点 FAQ 导航进入"><span class="nav-item-icon" data-nav-icon="document" aria-hidden="true"><svg[\s\S]*?<\/svg><\/span><span class="nav-label" title="Reset password">Reset password<\/span><\/span>/,
  );
});

test("nav tree renders distinct accessible outline icons for folder, document, file, and board", () => {
  const html = renderNavTreeHtml(
    [
      {
        id: "folder-1",
        label: "Docs",
        children: [
          {
            kind: "page",
            id: "p-doc",
            label: "Article",
            route: "/en/article",
            children: [],
          },
          {
            kind: "page",
            id: "p-file",
            label: "Spec PDF",
            route: "/en/spec-pdf",
            targetKind: "file",
            children: [],
          },
          {
            kind: "page",
            id: "p-board",
            label: "Architecture",
            route: "/en/arch",
            targetKind: "board",
            children: [],
          },
        ],
      },
    ],
    {
      idPrefix: "reader-nav",
      mountPrefix: "",
      currentRoute: "/en/article",
      locale: "en",
    },
  );
  const icons = [...html.matchAll(/data-nav-icon="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(icons, ["folder", "document", "file", "board"]);
  // Chevron precedes folder icon and label in group toggle.
  assert.match(
    html,
    /<button type="button" class="nav-group-toggle"[^>]*><span class="nav-chevron" aria-hidden="true">[\s\S]*?<\/span><span class="nav-item-icon" data-nav-icon="folder" aria-hidden="true">[\s\S]*?<\/span><span class="nav-toggle-label">Docs<\/span><\/button>/,
  );
});

test("the desktop sidebar and the drawer never share a panel id", () => {
  const { desktop, drawer } = renderBoth(manifest(), null);
  const ids = [...panelIds(desktop), ...panelIds(drawer)];
  assert.equal(new Set(ids).size, ids.length, "every panel id is unique");
  assert.ok(ids.every((id) => /^(reader-nav|nav-drawer)-/.test(id)));
  for (const html of [desktop, drawer]) {
    const panels = new Set(panelIds(html));
    for (const target of controlIds(html)) {
      assert(
        panels.has(target),
        `aria-controls="${target}" must resolve inside its own tree`,
      );
    }
  }
  assert.ok(controlIds(desktop).length >= 5);
});

test("labels are escaped, links stay inside the mount prefix, no id leaks", () => {
  const source = manifest();
  source.navigation[0].items[0] = {
    kind: "group",
    id: 'gr"oup',
    label: '<img src=x onerror="alert(1)"> & more',
    children: [
      {
        kind: "page",
        id: "pg",
        label: 'Q & "A" <b>',
        target: { kind: "document", documentId: "intro" },
      },
    ],
  };
  const { desktop } = renderBoth(source, "/en/intro");
  assert.doesNotMatch(desktop, /<img src=x/);
  assert.match(
    desktop,
    /data-nav-node="gr&quot;oup"/,
    "an id is escaped inside an attribute",
  );
  assert.match(
    desktop,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; more/,
  );
  assert.match(desktop, /Q &amp; &quot;A&quot; &lt;b&gt;/);
  assert.match(
    desktop,
    /<a href="\/s\/tree\/en\/intro" class="nav-link active" aria-current="page" title="[^"]*">/,
  );
});

test("the active page's Folder and parent ancestors are never collapsed", () => {
  const { tree } = renderBoth(manifest(), null);
  assert.deepEqual(
    activeAncestorIds(tree, "/en/guide/advanced/deep-dive/even-deeper"),
    ["deep", "adv", "guide", "guides"],
    "innermost first, the top-level group last",
  );
  assert.deepEqual(
    activeAncestorIds(tree, "/en/guide/child"),
    ["guide-retired", "guide", "guides"],
    "the same document also hangs under the retired parent, so it counts too",
  );
  assert.deepEqual(activeAncestorIds(tree, "/en/intro"), ["start"]);
  assert.deepEqual(activeAncestorIds(tree, "/en/standalone"), []);
  assert.deepEqual(activeAncestorIds(tree, null), []);
  assert.deepEqual(
    activeAncestorIds(tree, "/en/not-published"),
    [],
    "a route outside the tree protects nothing",
  );
  assert.deepEqual(
    effectiveCollapsedIds(
      ["guides", "adv", "start", "retired-xyz", "guide"],
      tree,
      "/en/guide/child",
    ),
    ["adv", "start"],
    "ancestors of the active page and unknown ids are dropped",
  );
  assert.deepEqual(
    effectiveCollapsedIds(["adv", "start"], tree, null),
    ["adv", "start"],
    "without an active page every known id may stay folded",
  );
});

test("the stored set is read tolerantly and bounded", () => {
  assert.deepEqual(parseCollapsedIds(null), []);
  assert.deepEqual(parseCollapsedIds(""), []);
  assert.deepEqual(parseCollapsedIds("not json"), []);
  assert.deepEqual(parseCollapsedIds('{"a":1}'), []);
  assert.deepEqual(parseCollapsedIds('["a","a"," b ",3,"",null]'), ["a", "b"]);
  const many = JSON.stringify(
    Array.from(
      { length: NAV_COLLAPSED_MAX_IDS + 25 },
      (_, index) => `n${index}`,
    ),
  );
  assert.equal(
    parseCollapsedIds(many).length,
    NAV_COLLAPSED_MAX_IDS,
    "a hand-edited value cannot grow the set without bound",
  );
  assert.equal(navCollapseStorageKey(""), "docfabric:reader:nav-collapsed:/");
  assert.equal(
    navCollapseStorageKey("/s/tree"),
    "docfabric:reader:nav-collapsed:/s/tree",
    "the key is isolated per mount prefix",
  );
  assert.equal(navScrollStorageKey(""), "docfabric:reader:nav-scroll:/");
  assert.equal(
    navScrollStorageKey("/s/tree"),
    "docfabric:reader:nav-scroll:/s/tree",
    "the scroll key is isolated per mount prefix",
  );
});

// ---------------------------------------------------------------------------
// restoreNavCollapse: the function ReaderLayout serializes inline
// ---------------------------------------------------------------------------

const pageHtml = (
  source: PublicationManifestV3,
  route: string | null,
): string => {
  const { tree } = renderBoth(source, route);
  const html = (prefix: string): string =>
    renderNavTreeHtml(tree, {
      idPrefix: prefix,
      mountPrefix: "/s/tree",
      currentRoute: route,
      locale: "zh-CN",
    });
  return (
    '<aside id="reader-nav" class="sidebar-left nav-tree" data-nav-scroll>' +
    html("reader-nav") +
    "</aside>" +
    '<div id="nav-drawer">' +
    html("nav-drawer") +
    "</div>"
  );
};

const KEY = navCollapseStorageKey("/s/tree");

const mount = (route: string | null, stored: string | null): Window => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/guide/advanced/deep-dive/even-deeper",
  });
  window.document.head.innerHTML = '<meta charset="utf-8">';
  window.document.body.innerHTML = pageHtml(manifest(), route);
  if (stored !== null) window.sessionStorage.setItem(KEY, stored);
  return window;
};

/** happy-dom's own Document type does not extend lib.dom's ParentNode. */
const asDocument = (window: Window): Document =>
  window.document as unknown as Document;

const stateOf = (
  window: Window,
  nodeId: string,
): Array<string | boolean | null> => {
  const document = window.document;
  const branch = document.querySelector(
    `#reader-nav [data-nav-node="${nodeId}"]`,
  );
  const toggle = branch?.querySelector("[data-nav-toggle]") ?? null;
  const panel = toggle?.getAttribute("aria-controls")
    ? document.getElementById(toggle.getAttribute("aria-controls") ?? "")
    : null;
  return [
    toggle?.getAttribute("aria-expanded") ?? null,
    panel?.hasAttribute("hidden") ?? null,
  ];
};

test("restore folds the remembered nodes in both trees and keeps the active path open", () => {
  const window = mount(
    "/en/guide/advanced/deep-dive/even-deeper",
    JSON.stringify(["guides", "adv", "start"]),
  );
  const document = asDocument(window);
  restoreNavCollapse(document, KEY);

  assert.deepEqual(
    stateOf(window, "start"),
    ["false", true],
    "a Folder off the active path stays folded",
  );
  for (const id of ["guides", "guide", "adv", "deep"]) {
    assert.deepEqual(
      stateOf(window, id),
      ["true", false],
      `${id} is an ancestor of the active page and is forced open`,
    );
  }
  const drawerToggle = document.querySelector(
    '#nav-drawer [data-nav-node="start"] [data-nav-toggle]',
  );
  assert.equal(drawerToggle?.getAttribute("aria-expanded"), "false");
  assert.equal(
    document
      .getElementById(drawerToggle?.getAttribute("aria-controls") ?? "")
      ?.hasAttribute("hidden"),
    true,
    "the drawer tree folds the same node under its own panel id",
  );
  assert.equal(
    window.sessionStorage.getItem(KEY),
    JSON.stringify(["start"]),
    "the pruned set replaces the stored one",
  );
  assert.equal(
    document.querySelectorAll('[data-nav-toggle][aria-expanded="false"]')
      .length,
    2,
    "exactly one node, in each of the two trees, is folded",
  );
});

test("a folded ancestor of the active page is corrected even when it was stored", () => {
  const window = mount(
    "/en/guide/advanced/deep-dive/even-deeper",
    JSON.stringify(["adv", "deep", "gone-since-last-build"]),
  );
  restoreNavCollapse(asDocument(window), KEY);
  assert.deepEqual(stateOf(window, "adv"), ["true", false]);
  assert.deepEqual(stateOf(window, "deep"), ["true", false]);
  assert.equal(
    window.sessionStorage.getItem(KEY),
    null,
    "nothing left to fold clears the key, and a retired id is forgotten",
  );
});

test("without an active page every remembered node folds; a blank store expands all", () => {
  const folded = mount(null, JSON.stringify(["guides", "start", "adv"]));
  restoreNavCollapse(asDocument(folded), KEY);
  for (const id of ["guides", "start", "adv"]) {
    assert.deepEqual(stateOf(folded, id), ["false", true]);
  }
  assert.equal(
    folded.sessionStorage.getItem(KEY),
    // Persisted in tree order, whatever order the reader folded them in.
    JSON.stringify(["start", "guides", "adv"]),
  );

  const fresh = mount("/en/guide/child", null);
  restoreNavCollapse(asDocument(fresh), KEY);
  for (const id of ["guides", "start", "adv", "guide"]) {
    assert.deepEqual(stateOf(fresh, id), ["true", false]);
  }
  assert.equal(fresh.sessionStorage.getItem(KEY), null);
});

test("a disabled sessionStorage leaves the tree expanded instead of failing", () => {
  const window = mount("/en/intro", JSON.stringify(["start"]));
  const session = window.sessionStorage;
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  assert(session);
  assert.doesNotThrow(() => restoreNavCollapse(asDocument(window), KEY));
  assert.deepEqual(stateOf(window, "start"), ["true", false]);
});

test("the serialized function is standalone: it runs from its own source text", () => {
  const window = mount(
    "/en/guide/advanced/deep-dive/even-deeper",
    JSON.stringify(["start", "guides"]),
  );
  const source = restoreNavCollapse.toString();
  assert.doesNotMatch(
    source,
    /\b(?:navTree|exports|import)\b/,
    "no module scope leaks into the text",
  );
  window.eval(`(${source})(document, ${JSON.stringify(KEY)});`);
  assert.deepEqual(stateOf(window, "start"), ["false", true]);
  assert.deepEqual(stateOf(window, "guides"), ["true", false]);
  assert.equal(window.sessionStorage.getItem(KEY), JSON.stringify(["start"]));
});

test("restoreNavScroll restores the last tree offset, clamps it and stays standalone", () => {
  const window = mount(null, null);
  const document = asDocument(window);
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

  window.sessionStorage.setItem(key, "900");
  const source = restoreNavScroll.toString();
  assert.doesNotMatch(
    source,
    /\b(?:navTree|exports|import)\b/,
    "no module scope leaks into the text",
  );
  window.eval(`(${source})(document, ${JSON.stringify(key)});`);
  assert.equal(nav.scrollTop, 800, "the offset is clamped to the scroll range");

  window.sessionStorage.setItem(key, "120");
  window.eval(`(${source})(document, ${JSON.stringify(key)});`);
  assert.equal(nav.scrollTop, 120, "a valid offset is restored exactly");

  window.sessionStorage.setItem(key, "not-a-number");
  window.eval(`(${source})(document, ${JSON.stringify(key)});`);
  assert.equal(
    nav.scrollTop,
    120,
    "an invalid value leaves the current offset",
  );
});

test("a disabled sessionStorage leaves the tree offset untouched", () => {
  const window = mount(null, null);
  const document = asDocument(window);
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
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  assert.doesNotThrow(() =>
    restoreNavScroll(document, navScrollStorageKey("/s/tree")),
  );
  assert.equal(nav.scrollTop, 0);
});

test("the desktop sidebar width and collapsed flag are applied before paint", () => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/guide",
  });
  const document = window.document as unknown as Document;
  const widthKey = navWidthStorageKey("/s/tree");
  const panelKey = navPanelStorageKey("/s/tree");
  assert.equal(widthKey, "docfabric:reader:nav-width:/s/tree");
  assert.equal(panelKey, "docfabric:reader:nav-panel:/s/tree");

  window.localStorage.setItem(widthKey, "9999");
  window.localStorage.setItem(panelKey, "true");
  const source = restoreNavLayout.toString();
  assert.doesNotMatch(
    source,
    /\b(?:navTree|exports|import)\b/,
    "no module scope leaks into the text",
  );
  window.eval(
    `(${source})(document, ${JSON.stringify(widthKey)}, ${JSON.stringify(panelKey)}, ${NAV_WIDTH_MIN}, ${NAV_WIDTH_MAX});`,
  );
  assert.equal(
    document.documentElement.style.getPropertyValue("--reader-nav-w"),
    `${NAV_WIDTH_MAX}px`,
    "a hand-edited width is clamped to the allowed maximum",
  );
  assert.equal(
    document.documentElement.getAttribute("data-nav-collapsed"),
    "true",
  );
});

test("a disabled localStorage keeps the template width and expanded sidebar", () => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/guide",
  });
  const document = window.document as unknown as Document;
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  assert.doesNotThrow(() =>
    restoreNavLayout(
      document,
      navWidthStorageKey("/s/tree"),
      navPanelStorageKey("/s/tree"),
      NAV_WIDTH_MIN,
      NAV_WIDTH_MAX,
    ),
  );
  assert.equal(
    document.documentElement.style.getPropertyValue("--reader-nav-w"),
    "",
  );
  assert.equal(
    document.documentElement.getAttribute("data-nav-collapsed"),
    null,
  );
});
