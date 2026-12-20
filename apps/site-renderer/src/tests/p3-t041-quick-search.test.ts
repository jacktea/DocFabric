// P3-T041 tests: the Cmd/Ctrl+K quick-search palette (ADR-058 §D6.2, spec
// §4.3.1). Pure ranking/grouping/gateway rules, the per-mode page config, and
// the palette itself against a real DOM: gateway vs static index, keyboard,
// focus return, and the zero-leak rule for a denied gateway answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { ReaderSource } from "../lib/loader.ts";
import { loadReaderSource } from "../lib/loader.ts";
import {
  buildQuickSearchIndex,
  quickSearchSuggestions,
  readerQuickSearchConfig,
} from "../lib/quickSearchServer.ts";
import {
  QUICK_SEARCH_DEBOUNCE_MS,
  QUICK_SEARCH_KIND_LIMITS,
  QUICK_SEARCH_LIMIT,
  gatewayFailure,
  groupQuickItems,
  itemsFromSearchResponse,
  matchRanges,
  moveQuickSelection,
  parseQuickSearchIndex,
  quickSearchGatewayUrl,
  quickSearchHref,
  searchQuickIndex,
  splitSearchTerms,
  suggestQuickItems,
  orderQuickItems,
  type QuickSearchConfig,
  type QuickSearchItem,
} from "../lib/quickSearch.ts";
import { mountQuickSearch } from "../lib/readerInteractions.ts";
import { gatewaySearchEndpoint } from "../lib/sameOriginGateway.ts";
import {
  PUBLIC_SITE,
  SESSION_COOKIE,
  searchAnswer,
  treePublication,
} from "./p3-t041-harness.ts";

const INDEX: QuickSearchItem[] = [
  {
    kind: "document",
    title: "Guide",
    subtitle: "User Guide",
    route: "/en/guide",
    locale: "en",
  },
  {
    kind: "document",
    title: "Guide 指南",
    subtitle: "用户指南",
    route: "/zh-CN/guide",
    locale: "zh-CN",
  },
  {
    kind: "heading",
    title: "Install the CLI",
    subtitle: "Guide",
    route: "/en/guide#g-install",
    locale: "en",
  },
  {
    kind: "heading",
    title: "Troubleshoot",
    subtitle: "Guide",
    route: "/en/guide#g-troubleshoot",
    locale: "en",
  },
  {
    kind: "faq",
    title: "How do I reset a password?",
    subtitle: "",
    route: "/en/faq/reset-password",
    locale: "en",
  },
  {
    kind: "api",
    title: "Platform API",
    subtitle: "",
    route: "/en/api/platform",
    locale: "en",
  },
  {
    kind: "api_operation",
    title: "Trigger build",
    subtitle: "POST /api/v1/sites/{siteId}/publications",
    route: "/en/api/platform#op-1-post-api-v1-sites-siteid-publications",
    locale: "en",
  },
];

const titles = (items: QuickSearchItem[]): string[] =>
  items.map((item) => item.title);

test("queries are whitespace-separated, case-insensitive terms that all must match", () => {
  assert.deepEqual(splitSearchTerms("  Guide   INSTALL "), [
    "Guide",
    "INSTALL",
  ]);
  assert.deepEqual(splitSearchTerms(" \t\n"), []);
  assert.equal(
    splitSearchTerms("a b c d e f g h i j k").length,
    8,
    "at most eight terms",
  );
  assert.deepEqual(searchQuickIndex(INDEX, "   ", "en"), []);
  assert.deepEqual(titles(searchQuickIndex(INDEX, "INSTALL", "en")), [
    "Install the CLI",
  ]);
  assert.deepEqual(
    titles(searchQuickIndex(INDEX, "guide install", "en")),
    ["Install the CLI"],
    "the context line counts: the heading belongs to the Guide",
  );
  assert.deepEqual(titles(searchQuickIndex(INDEX, "reset password", "en")), [
    "How do I reset a password?",
  ]);
  assert.deepEqual(searchQuickIndex(INDEX, "nothing-like-this", "en"), []);
});

test("rows are grouped by kind, the reading Locale first, title prefix before context", () => {
  const en = searchQuickIndex(INDEX, "guide", "en");
  assert.deepEqual(titles(en), [
    "Guide",
    "Guide 指南",
    "Install the CLI",
    "Troubleshoot",
  ]);
  const zh = searchQuickIndex(INDEX, "guide", "zh-CN");
  assert.deepEqual(titles(zh), [
    "Guide 指南",
    "Guide",
    "Install the CLI",
    "Troubleshoot",
  ]);
  assert.deepEqual(
    groupQuickItems(en, "zh-CN").map((group) => [
      group.label,
      group.rows.map((row) => row.index),
    ]),
    [
      ["文档", [0, 1]],
      ["章节", [2, 3]],
    ],
    "group labels follow the shell Locale and indexes stay flat for ↑/↓",
  );
  assert.deepEqual(
    groupQuickItems(en, "en").map((group) => group.label),
    ["Documents", "Sections"],
    "an English Site palette is labelled in English",
  );
  assert.deepEqual(
    searchQuickIndex(INDEX, "trigger build", null).map((item) => item.kind),
    ["api_operation"],
    "without a reading Locale every Locale ranks the same",
  );
});

test("a broad query cannot crowd the other groups out", () => {
  const wide: QuickSearchItem[] = [
    ...Array.from({ length: 8 }, (_, index) => ({
      kind: "document" as const,
      title: `Guide chapter ${index + 1}`,
      subtitle: "",
      route: `/en/chapter-${index + 1}`,
      locale: "en",
    })),
    ...INDEX.filter((item) => item.kind !== "document").map((item) => ({
      ...item,
      subtitle: `Guide · ${item.subtitle}`,
    })),
  ];
  const result = searchQuickIndex(wide, "guide", "en");
  assert.equal(
    result.filter((item) => item.kind === "document").length,
    QUICK_SEARCH_KIND_LIMITS.document,
  );
  assert.ok(
    result.some((item) => item.kind === "faq"),
    "the FAQ group survives",
  );
  assert.ok(
    result.some((item) => item.kind === "api_operation"),
    "the endpoint group survives",
  );
  assert.ok(result.length <= QUICK_SEARCH_LIMIT);
});

test("suggestions are the reading Locale's documents in order", () => {
  assert.deepEqual(titles(suggestQuickItems(INDEX, "zh-CN")), [
    "Guide 指南",
    "Guide",
  ]);
  assert.deepEqual(titles(suggestQuickItems(INDEX, "en", 1)), ["Guide"]);
  assert.deepEqual(
    suggestQuickItems(
      INDEX.filter((item) => item.kind === "faq"),
      "en",
    ),
    [],
  );
});

test("keyboard movement wraps, match ranges index the raw text", () => {
  assert.equal(moveQuickSelection(0, -1, 3), 2);
  assert.equal(moveQuickSelection(2, 1, 3), 0);
  assert.equal(moveQuickSelection(0, 1, 0), 0);
  assert.deepEqual(matchRanges("Install the CLI", "cli install"), [
    { start: 0, end: 7 },
    { start: 12, end: 15 },
  ]);
  assert.deepEqual(matchRanges("重置密码指南", "指南"), [{ start: 4, end: 6 }]);
  assert.deepEqual(
    matchRanges("a(b) [c]", "( ["),
    [
      { start: 1, end: 2 },
      { start: 5, end: 6 },
    ],
    "regex metacharacters match literally",
  );
  assert.deepEqual(matchRanges("abc", "a.c"), [], "and never act as a pattern");
  assert.deepEqual(matchRanges("anything", "  "), []);
});

test("the gateway URL is the mount-prefixed same-origin search endpoint", () => {
  assert.equal(gatewaySearchEndpoint("/s/tree"), "/s/tree/_gateway/search");
  assert.equal(gatewaySearchEndpoint(""), "/_gateway/search");
  assert.equal(
    quickSearchGatewayUrl(gatewaySearchEndpoint("/s/tree"), " reset password "),
    "/s/tree/_gateway/search?q=reset+password&offset=0&limit=24",
  );
  assert.equal(
    quickSearchGatewayUrl("/docs/_gateway/search", "指南", 8),
    "/docs/_gateway/search?q=%E6%8C%87%E5%8D%97&offset=0&limit=8",
  );
  assert.equal(
    quickSearchHref(
      { mountPrefix: "/s/tree" },
      { route: "/en/guide#g-install" },
    ),
    "/s/tree/en/guide#g-install",
  );
});

test("engine hits keep their order; unknown kinds and off-origin routes are dropped", () => {
  const { body } = searchAnswer({
    query: "guide",
    credential: SESSION_COOKIE,
    restricted: false,
  });
  const items = itemsFromSearchResponse(body);
  assert.deepEqual(
    items.map((item) => [item.kind, item.title, item.route, item.locale]),
    [
      ["document", "指南", "/zh-CN/guide", "zh-CN"],
      ["document", "Guide", "/en/guide", "en"],
      ["faq", "How do I reset a password?", "/en/faq/reset-password", "en"],
      ["api", "Platform API", "/en/api/platform", "en"],
    ],
    "neither the unknown kind nor the //evil.example route becomes a row",
  );
  assert.doesNotMatch(
    items[1]?.subtitle ?? "",
    /[<>]/,
    "the snippet is plain text",
  );
  assert.deepEqual(itemsFromSearchResponse({ items: "nope" }), []);
  assert.deepEqual(itemsFromSearchResponse(null), []);
  assert.deepEqual(
    itemsFromSearchResponse({
      items: [
        { kind: "document", title: "x", route: "/ok" },
        { kind: "document", title: " ", route: "/ok" },
      ],
    }).length,
    1,
  );
  const long = itemsFromSearchResponse({
    items: [
      { kind: "faq", title: "t", route: "/f", bodySnippet: "x".repeat(200) },
    ],
  });
  assert.equal(long[0]?.subtitle.length, 80);
  assert.ok(long[0]?.subtitle.endsWith("…"));

  const ordered = orderQuickItems(items, "en");
  assert.deepEqual(
    ordered.map((item) => item.title),
    ["Guide", "指南", "How do I reset a password?", "Platform API"],
    "another Locale's row stays in its group, after the reading Locale's",
  );
  assert.deepEqual(
    orderQuickItems(items, "en", 2).map((item) => item.title),
    ["Guide", "指南"],
    "a smaller overall limit drops the later groups first",
  );
});

test("401 asks for a login, 403 says forbidden, anything else but 200 is unavailable", () => {
  assert.equal(gatewayFailure(401), "needs-login");
  assert.equal(gatewayFailure(403), "forbidden");
  assert.equal(gatewayFailure(200), null);
  assert.equal(gatewayFailure(204), "unavailable");
  assert.equal(gatewayFailure(503), "unavailable");
  assert.equal(gatewayFailure(0), "unavailable");
});

test("the lazily fetched static index is shape-checked", () => {
  const parsed = parseQuickSearchIndex([
    {
      kind: "document",
      title: "Guide",
      route: "/en/guide",
      subtitle: "User Guide",
      locale: "en",
    },
    {
      kind: "document",
      title: "Evil",
      route: "https://evil.example/",
      locale: "en",
    },
    { kind: "wormhole", title: "x", route: "/x" },
    { kind: "faq", title: "", route: "/x" },
    null,
    "junk",
  ]);
  assert.deepEqual(parsed, [
    {
      kind: "document",
      title: "Guide",
      subtitle: "User Guide",
      route: "/en/guide",
      locale: "en",
    },
  ]);
  assert.deepEqual(parseQuickSearchIndex({ items: [] }), []);
});

// ---------------------------------------------------------------------------
// Server side: serialized index, suggestions and per-mode page config
// ---------------------------------------------------------------------------

test("the static index covers documents, h2–h4 headings, FAQ and API endpoints of the Publication", () => {
  const fixture = loadReaderSource(null);
  const publication = treePublication({ siteId: PUBLIC_SITE.siteId });
  const manifest = publication.manifest;
  // The pinned payloads, exactly as a build would read them from disk.
  const source: ReaderSource = {
    ...fixture,
    manifest,
    payloads: new Map(
      [...publication.resources].map(([path, resource]) => [
        path,
        resource.bytes,
      ]),
    ),
  };
  const index = buildQuickSearchIndex(source);
  const guide = index.filter((item) => item.kind === "heading");
  assert.deepEqual(
    guide.map((item) => [item.title, item.route, item.subtitle]),
    [
      ["Next steps", "/en/intro#intro-next", "Introduction"],
      ["Next steps", "/en/concepts/data-model#intro-next", "Data model"],
      ["Overview", "/en/guide#g-overview", "Guide"],
      ["Install", "/en/guide#g-install", "Guide"],
      ["Requirements", "/en/guide#g-requirements", "Guide"],
      ["Deploy", "/en/guide#g-deploy", "Guide"],
      ["Verify", "/en/guide#g-verify", "Guide"],
      ["Health checks", "/en/guide#g-checks", "Guide"],
      ["Troubleshoot", "/en/guide#g-troubleshoot", "Guide"],
      ["Next steps", "/en/guide/child#intro-next", "Guide child"],
      ["Next steps", "/en/guide/advanced/deep-dive#intro-next", "Deep dive"],
      [
        "Next steps",
        "/en/guide/advanced/deep-dive/even-deeper#intro-next",
        "Even deeper",
      ],
      ["Next steps", "/en/standalone#intro-next", "Standalone"],
      ["后续步骤", "/zh-CN/intro#intro-h1", "简介"],
      ["后续步骤", "/zh-CN/guide#guide-h1", "指南"],
      ["后续步骤", "/zh-CN/guide/child#child-h1", "指南子页"],
    ],
    "headings link to their block and name the document they belong to",
  );
  assert.deepEqual(
    index
      .filter((item) => item.kind === "document")
      .map((item) => [item.title, item.subtitle]),
    [
      ["Introduction", "Get started"],
      ["Data model", "Core concepts"],
      ["Guide", "User Guide"],
      ["Guide child", "User Guide"],
      ["Deep dive", "Advanced"],
      ["Even deeper", "Advanced"],
      ["Standalone", ""],
      ["简介", "开始使用"],
      ["指南", "用户指南"],
      ["指南子页", "用户指南"],
    ],
    "a document's context is its closest Folder; a page outside any group has none",
  );
  assert.deepEqual(
    index.filter((item) => item.kind === "faq").map((item) => item.route),
    ["/en/faq/reset-password"],
  );
  assert.deepEqual(
    index
      .filter((item) => item.kind === "api_operation")
      .map((item) => [item.title, item.subtitle]),
    [
      ["List publications", "GET /api/v1/sites/{siteId}/publications"],
      ["Trigger build", "POST /api/v1/sites/{siteId}/publications"],
    ],
  );
  assert.equal(index.filter((item) => item.kind === "api").length, 1);

  const bare = buildQuickSearchIndex({
    ...source,
    manifest: { ...manifest, faqs: [], apis: [] },
  });
  assert.equal(
    bare.some(
      (item) =>
        item.kind === "faq" ||
        item.kind === "api" ||
        item.kind === "api_operation",
    ),
    false,
    "no FAQ/API published: nothing to index",
  );

  // A payload that fails its identity or digest check is absent from the
  // reference page as well: its endpoints drop out, the rest of the index stays.
  const unreadable = buildQuickSearchIndex({ ...fixture, manifest });
  assert.equal(
    unreadable.some((item) => item.kind === "api_operation"),
    false,
    "endpoints of an unreadable payload are not indexed",
  );
  assert.equal(
    unreadable.filter((item) => item.kind === "document").length,
    10,
  );
  assert.equal(
    unreadable.some((item) => item.kind === "faq"),
    true,
    "the FAQ row comes from the manifest and needs no payload",
  );

  const offlineFixture = buildQuickSearchIndex(fixture);
  assert.ok(
    offlineFixture.some((item) => item.kind === "document"),
    "the default fixture builds too",
  );
  assert.ok(
    offlineFixture.some((item) => item.kind === "api_operation"),
    "including the endpoints of its API payload on disk",
  );
});

test("suggestions follow the nav order of the reading Locale, then the default Locale", () => {
  const manifest = treePublication({ siteId: PUBLIC_SITE.siteId }).manifest;
  assert.deepEqual(
    quickSearchSuggestions(manifest, "zh-CN").map((item) => [
      item.title,
      item.locale,
    ]),
    [
      ["简介", "zh-CN"],
      ["指南", "zh-CN"],
      ["指南子页", "zh-CN"],
    ],
  );
  assert.equal(quickSearchSuggestions(manifest, "en", 2).length, 2);
  assert.deepEqual(
    quickSearchSuggestions(manifest, "fr").map((item) => item.locale),
    ["en", "en", "en", "en", "en", "en", "en"],
    "a Locale without documents falls back to the default one",
  );
  const offered = quickSearchSuggestions(manifest, "en", 20);
  assert.equal(
    new Set(offered.map((item) => item.route)).size,
    offered.length,
    "a document that hangs under two navigation nodes is offered once",
  );
});

test("managed pages carry only the same-origin gateway; static pages carry the lazy index", () => {
  const manifest = treePublication({ siteId: PUBLIC_SITE.siteId }).manifest;
  const base = {
    manifest,
    effectiveTheme: null,
    publicationId: "pub_tree",
    buildId: null,
    assetPrefix: "/",
  };
  const managed: ReaderSource = {
    ...base,
    mode: "private",
    mountPrefix: PUBLIC_SITE.mountPrefix,
    managed: true,
  };
  const gateway = readerQuickSearchConfig(managed, "en");
  assert.equal(gateway.mode, "gateway");
  assert.equal(gateway.endpoint, "/s/tree/_gateway/search");
  assert.equal(gateway.searchUrl, "/s/tree/search");
  assert.equal(
    gateway.indexUrl,
    undefined,
    "a managed Site never points at a build-time index",
  );
  assert.deepEqual(
    gateway.suggestions.map((item) => item.route),
    [
      "/en/intro",
      "/en/concepts/data-model",
      "/en/guide",
      "/en/guide/child",
      "/en/guide/advanced/deep-dive",
      "/en/guide/advanced/deep-dive/even-deeper",
      "/en/standalone",
    ],
  );
  const serialized = JSON.stringify(gateway);
  assert.doesNotMatch(serialized, /site_tree|127\.0\.0\.1|api\/v1|siteId/);

  const fixture = readerQuickSearchConfig(loadReaderSource(null), "en");
  assert.equal(fixture.mode, "local");
  assert.equal(fixture.indexUrl, "/search-index.json");
  assert.equal(
    fixture.searchUrl,
    undefined,
    "the offline fixture has no search service to link to",
  );
  assert.equal(fixture.endpoint, undefined);

  const previous = { ...process.env };
  try {
    process.env.DOCFABRIC_SITE_ID = "site_export";
    process.env.DOCFABRIC_CORE_URL = "http://core.example.test/api/v1";
    const exported: ReaderSource = {
      ...base,
      mode: "remote",
      mountPrefix: "/docs",
    };
    const config = readerQuickSearchConfig(exported, "en");
    assert.equal(config.mode, "local");
    assert.equal(config.indexUrl, "/docs/search-index.json");
    assert.equal(
      config.searchUrl,
      "/docs/search",
      "the cross-origin export keeps its full search page",
    );
  } finally {
    process.env = previous;
  }
});

// ---------------------------------------------------------------------------
// The palette against a real DOM
// ---------------------------------------------------------------------------

const PALETTE_HTML = `
<a id="trigger" href="/s/tree/search" data-quick-search-open>搜索文档</a>
<textarea id="field"></textarea>
<div id="g-install">Install</div>
<dialog id="quick-search" class="quick-search" aria-labelledby="quick-search-title">
  <div class="quick-search-panel">
    <h2 id="quick-search-title">快速搜索</h2>
    <input id="quick-search-input" type="search" role="combobox" data-quick-search-input aria-controls="quick-search-results" />
    <button type="button" data-quick-search-close>Esc</button>
    <div id="quick-search-results" data-quick-search-results></div>
    <p role="status" data-quick-search-status></p>
    <span class="quick-search-mode-pill" data-quick-search-mode hidden></span>
    <a id="full" href="/s/tree/search" data-quick-search-full>完整检索页 →</a>
  </div>
</dialog>
`;

interface PaletteHarness {
  window: Window;
  document: Document;
  input: HTMLInputElement;
  list: HTMLElement;
  fetchCalls: Array<{ url: string; init: RequestInit | undefined }>;
  navigations: string[];
  reloads: number;
  revealed: string[];
  sleep(ms?: number): Promise<void>;
}

type Responder = (
  url: string,
) =>
  | { status: number; body: unknown }
  | Promise<{ status: number; body: unknown }>;

/** happy-dom's event classes are not lib.dom's; the runtime needs the shape. */
const mkEvent = <T extends object>(
  window: Window,
  EventClass: new (...args: never[]) => T,
  ...args: unknown[]
): Event => new EventClass(...(args as never[])) as unknown as Event;

const mountPalette = async (
  config: QuickSearchConfig,
  respond: Responder,
): Promise<PaletteHarness> => {
  const window = new Window({
    url: "https://tree.example.test/s/tree/en/guide",
  });
  const document = window.document as unknown as Document;
  document.body.innerHTML = PALETTE_HTML;
  const harness: PaletteHarness = {
    window,
    document,
    input: document.querySelector<HTMLInputElement>(
      "[data-quick-search-input]",
    )!,
    list: document.querySelector<HTMLElement>("[data-quick-search-results]")!,
    fetchCalls: [],
    navigations: [],
    reloads: 0,
    revealed: [],
    sleep: (ms = QUICK_SEARCH_DEBOUNCE_MS + 120) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  };
  mountQuickSearch(document, config, {
    locale: "zh-CN",
    fetchImpl: async (request, init) => {
      const url = String(request);
      harness.fetchCalls.push({ url, init });
      const answer = await respond(url);
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      });
    },
    navigate: (href) => void harness.navigations.push(href),
    reload: () => void (harness.reloads += 1),
    reveal: (target) => void harness.revealed.push(target.id),
  });
  return harness;
};

const open = (harness: PaletteHarness): void => {
  const trigger = harness.document.querySelector<HTMLElement>("#trigger")!;
  trigger.focus();
  trigger.dispatchEvent(
    mkEvent(harness.window, harness.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
};

const type = (harness: PaletteHarness, value: string): void => {
  harness.input.value = value;
  harness.input.dispatchEvent(
    mkEvent(harness.window, harness.window.Event, "input", { bubbles: true }),
  );
};

const key = (
  harness: PaletteHarness,
  value: string,
  init: KeyboardEventInit = {},
): void => {
  harness.input.dispatchEvent(
    mkEvent(harness.window, harness.window.KeyboardEvent, "keydown", {
      key: value,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
};

const rows = (harness: PaletteHarness): string[] =>
  [...harness.list.querySelectorAll('[role="option"]')].map(
    (option) =>
      option.querySelector(".quick-search-option-title")?.textContent ?? "",
  );

const LOCAL_CONFIG: QuickSearchConfig = {
  mode: "local",
  mountPrefix: "/s/tree",
  locale: "en",
  suggestions: INDEX.filter((item) => item.kind === "document"),
  indexUrl: "/s/tree/search-index.json",
};

const GATEWAY_CONFIG: QuickSearchConfig = {
  mode: "gateway",
  mountPrefix: "/s/tree",
  locale: "en",
  suggestions: INDEX.filter((item) => item.kind === "document").slice(0, 1),
  endpoint: "/s/tree/_gateway/search",
  searchUrl: "/s/tree/search",
};

test("the trigger opens the palette instead of leaving the page and lists the suggestions", async () => {
  const harness = await mountPalette(LOCAL_CONFIG, () => ({
    status: 200,
    body: [],
  }));
  const trigger = harness.document.querySelector<HTMLElement>("#trigger")!;
  assert.equal(trigger.getAttribute("aria-haspopup"), "dialog");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  const dialog = harness.document.getElementById(
    "quick-search",
  ) as HTMLDialogElement;
  assert.equal(dialog.open, false);

  open(harness);
  assert.equal(dialog.open, true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.ok(
    harness.document.activeElement === harness.input,
    "typing is ready at once",
  );
  assert.deepEqual(
    rows(harness),
    ["Guide", "Guide 指南"],
    "documents are offered before anything is typed",
  );
  assert.equal(harness.list.getAttribute("role"), "listbox");
  assert.equal(
    harness.input.getAttribute("aria-activedescendant"),
    "quick-search-results-option-0",
  );
  assert.equal(
    harness.navigations.length,
    0,
    "the /search link was not followed",
  );
  assert.equal(harness.fetchCalls.length, 0, "suggestions need no request");
  assert.equal(
    harness.document.querySelector("[data-quick-search-status]")?.textContent,
    "显示 2 个快捷入口",
  );
});

test("a static search loads the index once, groups and highlights, and Enter opens the row in the entrypoint", async () => {
  const harness = await mountPalette(LOCAL_CONFIG, (url) =>
    url.endsWith("/search-index.json")
      ? { status: 200, body: INDEX }
      : { status: 404, body: {} },
  );
  open(harness);
  type(harness, "GUIDE");
  await harness.sleep();
  assert.deepEqual(
    harness.fetchCalls.map((call) => call.url),
    ["/s/tree/search-index.json"],
  );
  assert.equal(harness.fetchCalls[0]?.init?.credentials, "same-origin");
  assert.deepEqual(rows(harness), [
    "Guide",
    "Guide 指南",
    "Install the CLI",
    "Troubleshoot",
  ]);
  assert.equal(
    harness.list.querySelectorAll(".quick-search-group-label").length,
    2,
    "文档 and 章节",
  );
  assert.equal(
    harness.list.querySelectorAll('[role="option"][aria-selected="true"]')
      .length,
    1,
  );
  const firstMark = harness.list.querySelector('[role="option"] mark');
  assert.equal(firstMark?.textContent, "Guide");
  type(harness, "reset");
  await harness.sleep();
  assert.equal(
    harness.fetchCalls.length,
    1,
    "the index is fetched once per page",
  );
  assert.deepEqual(rows(harness), ["How do I reset a password?"]);

  key(harness, "Enter");
  assert.deepEqual(harness.navigations, ["/s/tree/en/faq/reset-password"]);
  assert.equal(
    (harness.document.getElementById("quick-search") as HTMLDialogElement).open,
    false,
  );
  assert.equal(
    harness.document.activeElement?.id,
    "trigger",
    "focus returns to the opener",
  );
});

test("↑/↓ wrap through the rows and a same-document heading is revealed in place", async () => {
  const harness = await mountPalette(LOCAL_CONFIG, () => ({
    status: 200,
    body: INDEX,
  }));
  open(harness);
  key(harness, "ArrowDown");
  assert.equal(
    harness.input.getAttribute("aria-activedescendant"),
    "quick-search-results-option-1",
  );
  key(harness, "ArrowDown");
  assert.equal(
    harness.input.getAttribute("aria-activedescendant"),
    "quick-search-results-option-0",
    "↓ wraps to the first row",
  );
  key(harness, "ArrowUp");
  assert.equal(
    harness.input.getAttribute("aria-activedescendant"),
    "quick-search-results-option-1",
    "↑ wraps to the last row",
  );
  key(harness, "Enter");
  assert.deepEqual(harness.navigations, ["/s/tree/zh-CN/guide"]);

  type(harness, "install");
  await harness.sleep();
  assert.deepEqual(rows(harness), ["Install the CLI"]);
  key(harness, "Enter");
  assert.deepEqual(
    harness.navigations,
    ["/s/tree/zh-CN/guide"],
    "no navigation for a heading of this page",
  );
  assert.deepEqual(
    harness.revealed,
    ["g-install"],
    "the heading block is revealed",
  );
  assert.equal(
    harness.window.location.hash,
    "#g-install",
    "the address bar carries the anchor",
  );
});

test("the managed palette asks the mount-prefixed same-origin gateway and keeps the engine order", async () => {
  const harness = await mountPalette(GATEWAY_CONFIG, (url) =>
    searchAnswer({
      query:
        new URL(url, "https://tree.example.test").searchParams.get("q") ?? "",
      credential: SESSION_COOKIE,
      restricted: false,
    }),
  );
  open(harness);
  type(harness, "guide");
  await harness.sleep();
  assert.deepEqual(
    harness.fetchCalls.map((call) => call.url),
    ["/s/tree/_gateway/search?q=guide&offset=0&limit=24"],
    "the request stays on the Site origin, under the mount prefix",
  );
  assert.equal(
    harness.fetchCalls[0]?.init?.credentials,
    "same-origin",
    "the reader credential travels with it",
  );
  assert.deepEqual(rows(harness), [
    "Guide",
    "指南",
    "How do I reset a password?",
    "Platform API",
  ]);
  const links = [...harness.list.querySelectorAll('[role="option"]')];
  assert.equal(links[0]?.getAttribute("data-quick-index"), "0");
  key(harness, "Enter");
  assert.deepEqual(harness.navigations, ["/s/tree/en/guide"]);
});

test("the mode pill stays hidden until a search reports its mode, then uses the shell Locale", async () => {
  const harness = await mountPalette(GATEWAY_CONFIG, () => ({
    status: 200,
    body: {
      total: 0,
      offset: 0,
      limit: 24,
      items: [],
      searchMode: "hybrid",
    },
  }));
  const pill = harness.document.querySelector<HTMLElement>(
    "[data-quick-search-mode]",
  )!;
  open(harness);
  assert.equal(pill.hasAttribute("hidden"), true, "no mode before a search");
  assert.equal(pill.textContent, "", "the empty pill carries no text");
  assert.equal(pill.hasAttribute("data-search-mode"), false);
  type(harness, "guide");
  await harness.sleep();
  assert.equal(pill.hasAttribute("hidden"), false);
  assert.equal(pill.textContent, "混合语义检索");
  assert.equal(pill.getAttribute("data-search-mode"), "hybrid");
});

test("a denied gateway answer (401/403) becomes a notice, never a row", async () => {
  const denied = await mountPalette(GATEWAY_CONFIG, () => ({
    status: 401,
    body: { code: "UNAUTHORIZED" },
  }));
  open(denied);
  type(denied, "guide");
  await denied.sleep();
  assert.ok(
    denied.list.querySelector('[role="option"]') === null,
    "no option is rendered for a 401",
  );
  assert.equal(
    denied.list.getAttribute("role"),
    null,
    "a notice is not a listbox",
  );
  assert.equal(
    denied.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "needs-login",
  );
  assert.match(denied.list.textContent ?? "", /需要登录后才能搜索/);
  assert.equal(
    denied.list
      .querySelector("[data-quick-action]")
      ?.getAttribute("data-quick-action"),
    "reload",
  );
  denied.list.querySelector<HTMLElement>("[data-quick-action]")!.dispatchEvent(
    mkEvent(denied.window, denied.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(
    denied.reloads,
    1,
    "re-login reloads into the login page of the Site",
  );
  assert.equal(denied.navigations.length, 0);
  assert.equal(
    denied.document.querySelector("[data-quick-search-status]")?.textContent,
    "需要登录后才能搜索",
  );

  const forbidden = await mountPalette(GATEWAY_CONFIG, () => ({
    status: 403,
    body: { code: "FORBIDDEN" },
  }));
  open(forbidden);
  type(forbidden, "guide");
  await forbidden.sleep();
  assert.ok(forbidden.list.querySelector('[role="option"]') === null);
  assert.equal(
    forbidden.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "forbidden",
  );
  assert.match(forbidden.list.textContent ?? "", /当前账号无权搜索此站点/);
  assert.ok(
    forbidden.list.querySelector("[data-quick-action]") === null,
    "403 offers no re-login",
  );
});

test("an unavailable gateway offers a retry and an empty answer offers the full search page", async () => {
  let attempts = 0;
  const harness = await mountPalette(GATEWAY_CONFIG, () => {
    attempts += 1;
    return attempts === 1
      ? { status: 503, body: {} }
      : { status: 200, body: { items: [] } };
  });
  open(harness);
  type(harness, "nothing");
  await harness.sleep();
  assert.equal(
    harness.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "unavailable",
  );
  harness.list.querySelector<HTMLElement>("[data-quick-action]")!.dispatchEvent(
    mkEvent(harness.window, harness.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
  await harness.sleep(40);
  assert.equal(attempts, 2, "retry searches again");
  assert.equal(
    harness.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "empty",
  );
  assert.match(harness.list.textContent ?? "", /没有找到与“nothing”匹配的内容/);
  const full = harness.list.querySelector<HTMLAnchorElement>(
    "[data-quick-action='full']",
  );
  assert.equal(full?.getAttribute("href"), "/s/tree/search?q=nothing");
  full!.dispatchEvent(
    mkEvent(harness.window, harness.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(
    (harness.document.getElementById("quick-search") as HTMLDialogElement).open,
    false,
    "the palette closes before the full page opens",
  );
});

test("Escape, the Esc button, the backdrop and Cmd/Ctrl+K close; a text field keeps the shortcut", async () => {
  const harness = await mountPalette(LOCAL_CONFIG, () => ({
    status: 200,
    body: INDEX,
  }));
  const dialog = harness.document.getElementById(
    "quick-search",
  ) as HTMLDialogElement;
  const trigger = harness.document.querySelector<HTMLElement>("#trigger")!;
  const field = harness.document.getElementById("field") as HTMLElement;

  // Shortcut from the body: opens.
  harness.document.body.dispatchEvent(
    mkEvent(harness.window, harness.window.KeyboardEvent, "keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, true);
  assert.ok(harness.document.activeElement === harness.input);
  // Escape (the dialog's cancel event) closes and hands focus back.
  dialog.dispatchEvent(
    mkEvent(harness.window, harness.window.Event, "cancel", {
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, false);
  assert.ok(
    harness.document.activeElement === harness.document.body,
    "focus returns to where it was",
  );

  // Cmd+K toggles.
  harness.document.body.dispatchEvent(
    mkEvent(harness.window, harness.window.KeyboardEvent, "keydown", {
      key: "K",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, true);
  harness.input.dispatchEvent(
    mkEvent(harness.window, harness.window.KeyboardEvent, "keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, false, "Cmd/Ctrl+K inside the palette closes it");

  // Inside a text field the shortcut is left to the field.
  field.focus();
  const event = mkEvent(
    harness.window,
    harness.window.KeyboardEvent,
    "keydown",
    {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    },
  );
  field.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false, "the field keeps its shortcut");
  assert.equal(dialog.open, false);

  // The Esc button and a click on the backdrop.
  trigger.focus();
  open(harness);
  harness.document.querySelector("[data-quick-search-close]")!.dispatchEvent(
    mkEvent(harness.window, harness.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, false);
  assert.ok(harness.document.activeElement === trigger);
  open(harness);
  dialog.dispatchEvent(
    mkEvent(harness.window, harness.window.MouseEvent, "click", {
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(dialog.open, false, "a click on the backdrop closes");
  assert.ok(harness.document.activeElement === trigger);
  assert.equal(
    harness.document.documentElement.style.overflow,
    "",
    "the page scroll is unlocked again",
  );
});

test("Escape typed into the input closes the palette instead of clearing the query", async () => {
  const harness = await mountPalette(GATEWAY_CONFIG, () => ({
    status: 200,
    body: { items: [] },
  }));
  const dialog = harness.document.getElementById(
    "quick-search",
  ) as HTMLDialogElement;
  open(harness);
  type(harness, "guide");
  await harness.sleep();
  assert.notEqual(harness.input.value, "");
  key(harness, "Escape");
  assert.equal(dialog.open, false, "the search input does not keep Escape");
  assert.equal(
    harness.document.activeElement?.id,
    "trigger",
    "focus returns to the opener",
  );
  assert.equal(harness.navigations.length, 0);
});

test("an IME composition is searched once, when it commits", async () => {
  const harness = await mountPalette(LOCAL_CONFIG, () => ({
    status: 200,
    body: INDEX,
  }));
  open(harness);
  harness.input.value = "zhi";
  const composing = mkEvent(harness.window, harness.window.Event, "input", {
    bubbles: true,
  });
  Object.defineProperty(composing, "isComposing", { value: true });
  harness.input.dispatchEvent(composing);
  await harness.sleep();
  assert.equal(
    harness.fetchCalls.length,
    0,
    "pinyin keystrokes of a composition are not queries",
  );

  harness.input.value = "指南";
  harness.input.dispatchEvent(
    mkEvent(harness.window, harness.window.Event, "compositionend"),
  );
  await harness.sleep();
  assert.equal(
    harness.fetchCalls.length,
    1,
    "the committed text is searched, once",
  );
  assert.deepEqual(rows(harness), ["Guide 指南"]);
});

test("without the full-search link and without suggestions the palette still explains itself", async () => {
  const harness = await mountPalette(
    { ...LOCAL_CONFIG, suggestions: [], searchUrl: undefined },
    () => ({ status: 404, body: {} }),
  );
  assert.ok(
    harness.document.getElementById("full") === null,
    "no dead link to a page without a search service",
  );
  open(harness);
  assert.equal(
    harness.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "hint",
  );
  type(harness, "guide");
  await harness.sleep();
  assert.equal(
    harness.list
      .querySelector("[data-quick-state]")
      ?.getAttribute("data-quick-state"),
    "unavailable",
    "a missing index is reported, never faked",
  );
  assert.ok(harness.list.querySelector('[role="option"]') === null);
});
