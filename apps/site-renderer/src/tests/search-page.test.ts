import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeHighlightHtml,
  buildSearchUrl,
  parseSearchUrl,
  paginationWindow,
  paginationPageItems,
  pageCount,
  localeFilterRows,
  kindFilterRows,
  totalKindCount,
  faqCategoryRows,
  searchApiUrl,
  READER_SEARCH_PAGE_SIZE,
} from "../lib/search.ts";

test("highlight rendering escapes everything except the fixed mark pair", () => {
  assert.equal(
    escapeHighlightHtml("<mark>SSO</mark> & <script>alert(1)</script>"),
    "<mark>SSO</mark> &amp; &lt;script&gt;alert(1)&lt;/script&gt;",
  );
  assert.equal(
    escapeHighlightHtml("企业级<mark>SSO</mark>单点登录"),
    "企业级<mark>SSO</mark>单点登录",
  );
  // Source text that itself contains a literal mark pair re-renders as inert
  // mark tags (browsers ignore the unmatched closer); no other tag can ever
  // be forged because everything else stays escaped.
  assert.equal(
    escapeHighlightHtml("<mark>b</mark>x</mark>"),
    "<mark>b</mark>x</mark>",
  );
  assert.ok(!escapeHighlightHtml("<img src=x>").includes("<img"));
  assert.ok(
    !escapeHighlightHtml("<script>alert(1)</script>").includes("<script"),
  );
});

test("search URL state round-trips and stays shareable", () => {
  assert.equal(buildSearchUrl("  SSO  ", null, 0), "/search?q=SSO");
  assert.equal(buildSearchUrl("SSO", "en", 0), "/search?q=SSO&locale=en");
  assert.equal(
    buildSearchUrl("SSO", "en", 2),
    `/search?q=SSO&locale=en&offset=${2 * READER_SEARCH_PAGE_SIZE}`,
  );
  assert.equal(buildSearchUrl("", null, 0), "/search");
  assert.equal(
    buildSearchUrl("SSO", "zh-CN", 0, "faq", "cat-0123456789ab"),
    "/search?q=SSO&locale=zh-CN&kind=faq&category=cat-0123456789ab",
  );

  const parsed = parseSearchUrl("?q=SSO&locale=en&offset=10");
  assert.deepEqual(parsed, {
    query: "SSO",
    locale: "en",
    kind: null,
    category: null,
    offset: 10,
  });
  // Hand-edited junk falls back to defaults instead of erroring; an internal
  // category id can never become a reader filter.
  assert.deepEqual(
    parseSearchUrl(
      "?q=%20%20&locale=not a locale&kind=snippet&category=fcat-internal&offset=-3",
    ),
    {
      query: "",
      locale: null,
      kind: null,
      category: null,
      offset: 0,
    },
  );
  assert.equal(parseSearchUrl("?q=文档").query, "文档");
  assert.deepEqual(
    parseSearchUrl("?q=SSO&kind=faq&category=cat-fedcba987654"),
    {
      query: "SSO",
      locale: null,
      kind: "faq",
      category: "cat-fedcba987654",
      offset: 0,
    },
  );
});

test("pagination rail keeps a window with one ellipsis slot instead of every page", () => {
  assert.deepEqual(paginationPageItems(0, 0), []);
  assert.deepEqual(paginationPageItems(7, 0), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(paginationPageItems(20, 10), [
    0,
    "gap",
    9,
    10,
    11,
    "gap",
    19,
  ]);
  assert.deepEqual(paginationPageItems(20, 0), [0, 1, "gap", 19]);
  assert.deepEqual(paginationPageItems(20, 19), [0, "gap", 18, 19]);
});

test("pagination window and page count never invent results", () => {
  assert.deepEqual(paginationWindow(0, 0, 10), { from: 0, to: 0 });
  assert.deepEqual(paginationWindow(23, 0, 10), { from: 1, to: 10 });
  assert.deepEqual(paginationWindow(23, 20, 10), { from: 21, to: 23 });
  assert.deepEqual(paginationWindow(5, 0, 10), { from: 1, to: 5 });
  assert.equal(pageCount(23, 10), 3);
  assert.equal(pageCount(0, 10), 1);
  assert.equal(pageCount(10, 10), 1);
});

test("locale filter rows come from the exact family facets", () => {
  const rows = localeFilterRows(
    { kinds: { document: 6 }, locales: { "zh-CN": 4, en: 2 } },
    "zh-CN",
  );
  assert.deepEqual(
    rows.map((r) => [r.locale, r.count, r.active]),
    [
      ["en", 2, false],
      ["zh-CN", 4, true],
    ],
  );
  assert.deepEqual(
    localeFilterRows({ kinds: {}, locales: {} }, null).map((r) => r.locale),
    [],
  );
});

test("kind rows expose documents, FAQs and API definitions as real types", () => {
  const rows = kindFilterRows({
    kinds: { document: 6, faq: 3, api_contract: 2 },
    locales: {},
  });
  assert.deepEqual(
    rows.map((r) => [r.kind, r.enabled, r.count]),
    [
      ["document", true, 6],
      ["faq", true, 3],
      ["api_contract", true, 2],
    ],
  );
  assert.equal(
    totalKindCount({
      kinds: { document: 6, faq: 3, api_contract: 2 },
      locales: {},
    }),
    11,
  );
  assert.equal(
    totalKindCount({ kinds: { document: 0, faq: 0 }, locales: {} }),
    0,
  );
});

test("api_contract is a shareable reader kind filter", () => {
  assert.equal(
    buildSearchUrl("SSO", "zh-CN", 0, "api_contract"),
    "/search?q=SSO&locale=zh-CN&kind=api_contract",
  );
  assert.deepEqual(parseSearchUrl("?q=SSO&kind=api_contract"), {
    query: "SSO",
    locale: null,
    kind: "api_contract",
    category: null,
    offset: 0,
  });
});

test("FAQ category rows use only opaque keys and the frozen payload names", () => {
  const rows = faqCategoryRows(
    {
      kinds: { faq: 4 },
      locales: { "zh-CN": 4 },
      faqCategories: { "cat-0123456789ab": 3, "cat-fedcba987654": 1 },
    },
    {
      "cat-0123456789ab": "入门指南",
      "cat-fedcba987654": "账单",
    },
    "cat-fedcba987654",
  );
  assert.deepEqual(
    rows.map((r) => [r.key, r.name, r.count, r.active]),
    [
      ["cat-0123456789ab", "入门指南", 3, false],
      ["cat-fedcba987654", "账单", 1, true],
    ],
  );
  // An internal id is never a valid facet key.
  assert.deepEqual(
    faqCategoryRows(
      { kinds: {}, locales: {}, faqCategories: { "fcat-1": 1 } },
      {},
      null,
    ),
    [],
  );
});

test("the gateway URL targets the anonymous Core operation, never the engine", () => {
  const url = searchApiUrl(
    { siteId: "site-1", coreBaseUrl: "http://127.0.0.1:8080/" },
    "SSO",
    null,
    0,
  );
  assert.equal(
    url,
    "http://127.0.0.1:8080/api/v1/public/sites/site-1/search?q=SSO&offset=0&limit=10",
  );
  assert.ok(!url.includes("7700"), "browser never reaches the engine");
  const faqUrl = searchApiUrl(
    { siteId: "site-1", coreBaseUrl: "http://127.0.0.1:8080/" },
    "SSO",
    "zh-CN",
    0,
    "faq",
    "cat-0123456789ab",
  );
  assert.equal(
    faqUrl,
    "http://127.0.0.1:8080/api/v1/public/sites/site-1/search?q=SSO&locale=zh-CN&kind=faq&category=cat-0123456789ab&offset=0&limit=10",
  );
  // P7-T005 private SSR keeps the browser fetch same-origin so the reader
  // session never leaves the reader origin.
  assert.equal(
    searchApiUrl({ siteId: "site-1", coreBaseUrl: "" }, "SSO", null, 0),
    "/api/v1/public/sites/site-1/search?q=SSO&offset=0&limit=10",
  );
  // P3-T022 managed runtime: the browser only sees the mount-prefixed same-origin
  // gateway, never a Site id or a Core origin.
  const managedUrl = searchApiUrl(
    { searchEndpoint: "/s/help/_gateway/search" },
    "SSO",
    null,
    0,
  );
  assert.equal(managedUrl, "/s/help/_gateway/search?q=SSO&offset=0&limit=10");
  assert.ok(!managedUrl.includes("site-1"));
  assert.ok(!managedUrl.includes("http"));
});
