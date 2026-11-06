import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeHighlightHtml,
  buildSearchUrl,
  parseSearchUrl,
  paginationWindow,
  pageCount,
  localeFilterRows,
  kindFilterRows,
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

  const parsed = parseSearchUrl("?q=SSO&locale=en&offset=10");
  assert.deepEqual(parsed, { query: "SSO", locale: "en", offset: 10 });
  // Hand-edited junk falls back to defaults instead of erroring.
  assert.deepEqual(parseSearchUrl("?q=%20%20&locale=not a locale&offset=-3"), {
    query: "",
    locale: null,
    offset: 0,
  });
  assert.equal(parseSearchUrl("?q=文档").query, "文档");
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

test("kind rows keep the honest later-phase entries disabled", () => {
  const rows = kindFilterRows({ kinds: { document: 6 }, locales: {} });
  assert.deepEqual(
    rows.map((r) => [r.kind, r.enabled, r.count]),
    [
      ["document", true, 6],
      ["faq", false, null],
      ["api_contract", false, null],
    ],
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
});
