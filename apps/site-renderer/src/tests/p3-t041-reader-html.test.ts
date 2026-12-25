// P3-T041 tests: what the managed multi-site runtime really serves. A freshly
// built renderer process runs against the local mock Core (see the harness), so
// these cases pin the server-rendered tree, the palette/lightbox hooks, the
// zero-leak page config and the restricted 401/403 path end to end.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { GET as searchIndexEndpoint } from "../pages/search-index.json.ts";
import { loadReaderSource } from "../lib/loader.ts";
import {
  navCollapseStorageKey,
  navPanelStorageKey,
  navScrollStorageKey,
  navWidthStorageKey,
} from "../lib/navTree.ts";
import {
  QUICK_SEARCH_GATEWAY_LIMIT,
  itemsFromSearchResponse,
  quickSearchGatewayUrl,
} from "../lib/quickSearch.ts";
import { buildQuickSearchIndex } from "../lib/quickSearchServer.ts";
import { gatewaySearchEndpoint } from "../lib/sameOriginGateway.ts";
import {
  PUBLIC_SITE,
  RESTRICTED_SITE,
  SESSION_COOKIE,
  httpJson,
  startStack,
  type Stack,
} from "./p3-t041-harness.ts";

let stack: Stack;

before(async () => {
  stack = await startStack();
});

after(async () => {
  await stack?.stop();
});

const page = (requestPath: string, headers: Record<string, string> = {}) =>
  httpJson(stack.rendererPort, requestPath, PUBLIC_SITE.host, headers);

const restricted = (
  requestPath: string,
  headers: Record<string, string> = {},
) => httpJson(stack.rendererPort, requestPath, RESTRICTED_SITE.host, headers);

const ids = (html: string): string[] =>
  [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);

const PALETTE_HOOKS = [
  "#quick-search",
  "#quick-search-title",
  "#quick-search-input",
  "#quick-search-results",
  "[data-quick-search-status]",
  "[data-quick-search-close]",
  "[data-quick-search-full]",
  "#reader-lightbox",
  "#reader-lightbox-title",
  "[data-lightbox-close]",
  "[data-lightbox-stage]",
  "[data-lightbox-caption]",
  "#reader-toast",
];

/** The hooks exist exactly once, and every ARIA reference resolves to one id. */
const assertPaletteHooks = (html: string): void => {
  const all = ids(html);
  for (const selector of PALETTE_HOOKS) {
    const id = selector.startsWith("#") ? selector.slice(1) : null;
    if (id) {
      assert.equal(
        all.filter((value) => value === id).length,
        1,
        `${selector} exists once`,
      );
    } else {
      const attribute = selector.slice(1, -1);
      const occurrences = [
        ...html.matchAll(new RegExp(`\\s${attribute}(?=[\\s/>])`, "g")),
      ].length;
      assert.equal(occurrences, 1, `${selector} exists once`);
    }
  }
  for (const match of html.matchAll(
    /\saria-(?:controls|labelledby|describedby)="([^"]+)"/g,
  )) {
    for (const reference of match[1]?.split(/\s+/) ?? []) {
      assert.equal(
        all.filter((value) => value === reference).length,
        1,
        `aria reference "${reference}" resolves to exactly one element`,
      );
    }
  }
};

test("a document page renders one merged tree with unique ids and the scoped restore script", async () => {
  const { status, body } = await page("/s/tree/en/guide/advanced/deep-dive");
  assert.equal(status, 200);
  const all = ids(body);
  const duplicates = all.filter((id, index) => all.indexOf(id) !== index);
  assert.deepEqual(duplicates, [], "no id is emitted twice on the page");

  // P8-T020: the desktop sidebar and the mobile drawer share one tree DOM.
  assert.equal(
    (body.match(/class="sidebar-left nav-tree"/g) ?? []).length,
    1,
    "exactly one navigation tree is server-rendered",
  );
  assert.equal(body.includes('id="nav-drawer"'), false);
  const tree =
    /<aside[^>]*id="reader-nav"[\s\S]*?<\/aside>/.exec(body)?.[0] ?? "";
  assert(tree.length > 0, "the merged tree is rendered");
  const panels = [
    ...tree.matchAll(
      /<ul class="nav-(?:list|children)" id="(reader-nav-[^"]+)"/g,
    ),
  ].map((match) => match[1] ?? "");
  assert.ok(panels.length >= 7);
  for (const target of [...tree.matchAll(/aria-controls="([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  )) {
    assert(panels.includes(target), `aria-controls="${target}" resolves`);
  }

  assert.match(
    body,
    /<script>\(function restoreNavCollapse\(root, storageKey\)/,
    "the restore function is serialized as a blocking inline script",
  );
  assert(
    body.includes(
      `(document, ${JSON.stringify(navCollapseStorageKey(PUBLIC_SITE.mountPrefix))});`,
    ),
  );
  assert.match(
    body,
    /<script>\(function restoreNavScroll\(root, storageKey\)/,
    "the tree scroll offset is restored before paint",
  );
  assert(
    body.includes(
      `(document, ${JSON.stringify(navScrollStorageKey(PUBLIC_SITE.mountPrefix))});`,
    ),
  );
  assert.match(
    body,
    /data-nav-scroll/,
    "the desktop tree is the scroll-restore target",
  );
  assert.match(
    body,
    /<script>\(function restoreNavLayout\(doc, widthKey, panelKey, minWidth, maxWidth\)/,
    "the sidebar width and collapsed flag are restored before paint",
  );
  assert(
    body.includes(
      `${JSON.stringify(navWidthStorageKey(PUBLIC_SITE.mountPrefix))}, ${JSON.stringify(navPanelStorageKey(PUBLIC_SITE.mountPrefix))}`,
    ),
  );
  assert.match(body, /data-storage-scope="\/s\/tree"/);
  assert.match(
    body,
    /<div class="nav-resizer" data-nav-resizer role="separator" aria-orientation="vertical" aria-label="[^"]+" aria-valuemin="200" aria-valuemax="460"/,
    "the desktop tree offers a keyboard-focusable resize handle",
  );
  assert.match(
    body,
    /<button type="button" class="nav-panel-toggle" data-nav-panel-toggle aria-controls="reader-nav"/,
    "the header offers a sidebar collapse toggle",
  );
  assert.match(
    body,
    /<button[^>]*class="nav-drawer-toggle"[^>]*data-drawer-open[^>]*aria-controls="reader-nav"/,
    "the narrow-screen toggle controls the same single tree",
  );

  assert.match(
    body,
    /<a href="\/s\/tree\/en\/guide\/advanced\/deep-dive" class="nav-link active" aria-current="page" title="Deep dive"><span class="nav-item-icon" data-nav-icon="document" aria-hidden="true"><svg[\s\S]*?<\/svg><\/span><span class="nav-label">Deep dive<\/span><\/a>/,
    "the active page is marked on its link, inside the mount prefix",
  );
  assert.equal(
    tree.split('aria-current="page"').length - 1,
    1,
    "one active link in the merged tree",
  );
  const treeLinks = [
    ...tree.matchAll(/<a href="([^"]*)" class="nav-link/g),
  ].map((match) => match[1] ?? "");
  assert.ok(treeLinks.length >= 8, `merged tree links: ${treeLinks.length}`);
  assert.equal(
    treeLinks.every((href) => /^\/s\/tree(?:\/|$)/.test(href)),
    true,
    "no tree link escapes the managed entrypoint",
  );
});

test("the page carries the palette, lightbox and status hooks the script mounts on", async () => {
  const { status, body } = await page("/s/tree/en/guide");
  assert.equal(status, 200);
  assertPaletteHooks(body);
  assert.match(
    body,
    /<input[^>]*id="quick-search-input"[^>]*type="search"[^>]*role="combobox"[^>]*aria-autocomplete="list"[^>]*aria-expanded="false"[^>]*aria-controls="quick-search-results"/,
  );
  assert.match(
    body,
    /<a\s+class="search-box"\s+href="\/s\/tree\/search"\s+data-test="search-entry"\s+data-quick-search-open\s*>/,
    "the header entry stays a plain link to the full search page",
  );
  assert.match(
    body,
    /<span class="search-kbd">\s*<span class="search-kbd-mac">⌘K<\/span>\s*<span class="search-kbd-other">Ctrl K<\/span>\s*<\/span>\s*<span class="search-name">Search docs<\/span>\s*<\/a>/,
    "the hint is part of the entry's text, and a hidden copy names it on narrow screens",
  );
  assert.equal(
    /<a[^>]*class="search-box"[^>]*aria-label=/.test(body),
    false,
    "no aria-label: the accessible name is exactly the visible text",
  );
  assert.match(
    body,
    /<button[^>]*data-quick-search-close[^>]*>\s*<span class="sr-only">Close quick search \(<\/span>Esc\s*<span class="sr-only">\)<\/span>\s*<\/button>/,
    "the Esc button is named by content with the visible Esc inside the name",
  );
  assert.equal(
    /<button[^>]*data-quick-search-close[^>]*aria-label=/.test(body),
    false,
    "no aria-label that would diverge from the visible text",
  );
  assert.match(body, /<span class="search-kbd-mac">⌘K<\/span>/);
  assert.match(body, /<span class="search-kbd-other">Ctrl K<\/span>/);
  assert.match(
    body,
    /root\.setAttribute\(\s*"data-os",/,
    "the platform hint is resolved before first paint",
  );
  assert.match(body, /root\.classList\.add\("reader-js"\);/);
  assert.match(
    body,
    /<p id="reader-toast" class="reader-toast" role="status"><\/p>/,
  );

  const config = JSON.parse(
    /<script type="application\/json" data-quick-search-config>([\s\S]*?)<\/script>/.exec(
      body,
    )?.[1] ?? "null",
  );
  assert.equal(config.mode, "gateway");
  assert.equal(config.endpoint, gatewaySearchEndpoint(PUBLIC_SITE.mountPrefix));
  assert.equal(config.endpoint, "/s/tree/_gateway/search");
  assert.equal(config.mountPrefix, "/s/tree");
  assert.equal(config.locale, "en");
  assert.equal(config.searchUrl, "/s/tree/search");
  assert.equal(
    config.indexUrl,
    undefined,
    "a managed Site never points at a serialized index",
  );
  assert.ok(config.suggestions.length > 0);
  assert.match(
    body,
    /<a href="\/s\/tree\/search" class="quick-search-full" data-quick-search-full>/,
  );

  // The build id is public by design: published assets are served from
  // /{mountPrefix}/_pub/{buildId}/… with long-lived immutable caching.
  for (const secret of [
    "site_tree",
    "pub_tree",
    "127.0.0.1",
    "/api/v1",
    "siteId",
    "coreBaseUrl",
  ]) {
    assert.equal(
      body.includes(secret),
      false,
      `"${secret}" never reaches the public HTML`,
    );
  }
});

test("the TOC lists h2–h4 of the body in both copies; anchors and zoom triggers are runtime enhancements", async () => {
  const { body } = await page("/s/tree/en/guide");
  const tocIds = [...body.matchAll(/data-toc-id="([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
  const unique = [...new Set(tocIds)];
  assert.deepEqual(unique, [
    "g-overview",
    "g-install",
    "g-requirements",
    "g-deploy",
    "g-verify",
    "g-checks",
    "g-troubleshoot",
  ]);
  assert.equal(
    tocIds.length,
    unique.length * 2,
    "one link per heading in the aside and in the drawer",
  );
  assert.match(
    body,
    /<aside class="sidebar-right toc-aside" aria-label="On this page">/,
  );

  // Server output stays the shared renderer's: no reader-only control is baked in.
  assert.match(
    body,
    /<h2 id="g-overview" data-block-id="g-overview" class="kdoc-heading kdoc-h2">Overview<\/h2>/,
  );
  assert.match(
    body,
    /<figure id="g-diagram" data-block-id="g-diagram" class="kdoc-image" style="text-align: center"><img class="kdoc-image-img"/,
  );
  assert.equal(body.includes("data-copy-anchor"), false);
  assert.equal(body.includes("data-lightbox-open"), false);
});

test("every page type carries the palette; pages without a document tree render no fold control", async () => {
  const home = await page("/s/tree");
  assert.equal(home.status, 200);
  assertPaletteHooks(home.body);
  const homeConfig = JSON.parse(
    /<script type="application\/json" data-quick-search-config>([\s\S]*?)<\/script>/.exec(
      home.body,
    )?.[1] ?? "null",
  );
  assert.equal(homeConfig.mode, "gateway");

  const faq = await page("/s/tree/en/faq/reset-password");
  assert.equal(faq.status, 200);
  assertPaletteHooks(faq.body);
  assert.equal(
    faq.body.includes("data-nav-toggle"),
    false,
    "FAQ pages own their category navigation",
  );
  assert.match(faq.body, /data-toc-id="faq_reset-h1"/);

  const api = await page("/s/tree/en/api/platform");
  assert.equal(api.status, 200);
  assertPaletteHooks(api.body);
  assert.match(api.body, /class="api-response-headers"/);
  assert.match(api.body, /class="api-constraint-pill"[^>]*>\s*Const no-store/);
  const search = await page("/s/tree/search");
  assert.equal(search.status, 200);
  assertPaletteHooks(search.body);
  assert.match(
    search.body,
    /data-test="search-entry"\s+data-quick-search-open/,
    "the full search page keeps its own entry",
  );
});

test("the managed runtime never serves the build machine's search index", async () => {
  const inside = await page("/s/tree/search-index.json");
  assert.equal(inside.status, 404);
  assert.equal(
    inside.headers["content-type"] ?? "",
    "text/html; charset=utf-8",
    "the generic status page, not JSON",
  );
  assert.equal(
    inside.body.includes('"kind":"document"'),
    false,
    "no index row is served",
  );
  const outside = await page("/search-index.json");
  assert.equal(outside.status, 404);
  assert.equal(outside.body.includes('"kind"'), false);
});

test("the static index endpoint answers only a static build", async () => {
  const previous = { ...process.env };
  try {
    delete process.env.DOCFABRIC_RENDERER_MODE;
    delete process.env.DOCFABRIC_CORE_URL;
    delete process.env.DOCFABRIC_SITE_ID;
    delete process.env.DOCFABRIC_SITE_MODE;
    const response = await searchIndexEndpoint({} as never);
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type") ?? "",
      /^application\/json; charset=utf-8$/,
    );
    assert.deepEqual(
      await response.json(),
      JSON.parse(JSON.stringify(buildQuickSearchIndex(loadReaderSource()))),
      "the file is the serialized index of the frozen Publication",
    );

    process.env.DOCFABRIC_RENDERER_MODE = "multi-site";
    const refused = await searchIndexEndpoint({} as never);
    assert.equal(refused.status, 404);
    assert.equal(refused.headers.get("cache-control"), "no-store");
    assert.equal(await refused.text(), "");
  } finally {
    process.env = previous;
  }
});

test("the palette's gateway request reaches Core on the Site origin and returns its answer untouched", async () => {
  const endpoint = gatewaySearchEndpoint(PUBLIC_SITE.mountPrefix);
  // The URL the palette builds is already the request path: same origin, mount prefixed.
  const requestPath = quickSearchGatewayUrl(endpoint, "guide");
  const prior = stack.searches.length;
  const answer = await page(requestPath);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers["cache-control"], "no-store");
  const payload = JSON.parse(answer.body);
  assert.equal(payload.limit, QUICK_SEARCH_GATEWAY_LIMIT);
  assert.equal(payload.offset, 0);
  assert.deepEqual(
    itemsFromSearchResponse(payload).map((item) => item.title),
    ["指南", "Guide", "How do I reset a password?", "Platform API"],
    "the hostile rows are dropped by the palette's own normalization",
  );
  const forwarded = stack.searches[prior];
  assert(forwarded);
  assert.equal(forwarded.siteId, PUBLIC_SITE.siteId);
  assert.equal(forwarded.query, "guide");
});

test("a restricted Site serves its pages only to a reader with a session, without caching", async () => {
  const anonymous = await restricted("/s/private/en/guide");
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.body, /<h1>需要登录<\/h1>/);
  assert.equal(
    anonymous.body.includes("data-quick-search-config"),
    false,
    "no palette config for a denied reader",
  );
  assert.equal(
    anonymous.body.includes("data-nav-toggle"),
    false,
    "no document tree",
  );
  assert.equal(
    anonymous.body.includes("Troubleshoot"),
    false,
    "no published content",
  );
  assert.equal(
    anonymous.body.includes("site_private"),
    false,
    "no Site identity on the login page",
  );
  assert.match(anonymous.headers["cache-control"] ?? "", /no-store/);

  const reader = await restricted("/s/private/en/guide", {
    cookie: SESSION_COOKIE,
  });
  assert.equal(reader.status, 200);
  assert.match(reader.headers["cache-control"] ?? "", /no-store/);
  assert.match(reader.headers["cache-control"] ?? "", /private/);
  assert.match(reader.headers["vary"] ?? "", /Cookie/);
  assert.match(reader.body, /data-storage-scope="\/s\/private"/);
  assert(
    reader.body.includes(
      `(document, ${JSON.stringify(navCollapseStorageKey(RESTRICTED_SITE.mountPrefix))});`,
    ),
    "the folded-tree memory is keyed per Site",
  );
  assert(
    reader.body.includes(
      `(document, ${JSON.stringify(navScrollStorageKey(RESTRICTED_SITE.mountPrefix))});`,
    ),
    "the tree scroll memory is keyed per Site",
  );
  const config = JSON.parse(
    /<script type="application\/json" data-quick-search-config>([\s\S]*?)<\/script>/.exec(
      reader.body,
    )?.[1] ?? "null",
  );
  assert.equal(config.endpoint, "/s/private/_gateway/search");
  assert.equal(config.indexUrl, undefined);
  for (const secret of [
    "site_private",
    "pub_private",
    "bld_private",
    "127.0.0.1",
    "/api/v1",
  ]) {
    assert.equal(
      reader.body.includes(secret),
      false,
      `"${secret}" never reaches the restricted HTML`,
    );
  }
});

test("a restricted reader's search is denied without a session and carries no rows", async () => {
  const endpoint = gatewaySearchEndpoint(RESTRICTED_SITE.mountPrefix);
  const requestPath = quickSearchGatewayUrl(endpoint, "guide");

  const anonymous = await restricted(requestPath);
  assert.equal(anonymous.status, 401);
  assert.deepEqual(JSON.parse(anonymous.body), { code: "UNAUTHORIZED" });
  assert.equal(
    anonymous.body.includes("items"),
    false,
    "no result row, title or count leaks",
  );
  assert.equal(anonymous.headers["cache-control"], "no-store");

  const forbidden = await restricted(requestPath, {
    cookie: "docfabric_session=forbidden",
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.includes("Guide"), false);

  const prior = stack.searches.length;
  const reader = await restricted(requestPath, { cookie: SESSION_COOKIE });
  assert.equal(reader.status, 200);
  assert.equal(JSON.parse(reader.body).items.length, 6);
  assert.equal(
    stack.searches[prior]?.credential,
    SESSION_COOKIE,
    "the reader's own credential is what reaches Core",
  );
  assert.equal(
    (
      await page(
        quickSearchGatewayUrl(
          gatewaySearchEndpoint(PUBLIC_SITE.mountPrefix),
          "guide",
        ),
        { cookie: SESSION_COOKIE },
      )
    ).status,
    200,
    "a public Site answers with or without a credential",
  );
});
