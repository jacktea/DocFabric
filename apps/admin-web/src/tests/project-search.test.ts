import { FixtureSearchService } from "../fixtures/services/searchServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HttpSearchService,
  type ProjectSearchResult,
} from "../services/searchService.ts";
import { parseHighlightTokens } from "../components/search/highlightTokens.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("HttpSearchService: serializes query options correctly and sets headers", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = input.toString();
    capturedHeaders = (init?.headers || {}) as Record<string, string>;
    const mockResult: ProjectSearchResult = {
      items: [],
      total: 0,
      offset: 10,
      limit: 20,
      facets: {
        kinds: { document: 0, faq: 0, api_contract: 0, snippet: 0 },
        editorialStates: { draft: 0, in_review: 0, approved: 0, archived: 0 },
        locales: {},
        spaces: {},
      },
    };
    return new Response(JSON.stringify(mockResult), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const service = new HttpSearchService(
      "http://127.0.0.1:8080/api/v1",
      () => ({
        Authorization: "Bearer test-token-12345678901234567890123456789012",
      }),
    );

    const result = await service.search("proj-1", {
      q: "SSO 登录",
      kind: "document",
      spaceId: "space-guides",
      categoryId: "fcat-getting-started",
      locale: "zh-CN",
      editorialState: "approved",
      offset: 10,
      limit: 20,
    });

    assert.equal(result.offset, 10);
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.pathname, "/api/v1/projects/proj-1/search");
    assert.equal(parsed.searchParams.get("q"), "SSO 登录");
    assert.equal(parsed.searchParams.get("kind"), "document");
    assert.equal(parsed.searchParams.get("spaceId"), "space-guides");
    assert.equal(parsed.searchParams.get("categoryId"), "fcat-getting-started");
    assert.equal(parsed.searchParams.get("locale"), "zh-CN");
    assert.equal(parsed.searchParams.get("editorialState"), "approved");
    assert.equal(parsed.searchParams.get("offset"), "10");
    assert.equal(parsed.searchParams.get("limit"), "20");
    assert.equal(
      capturedHeaders["Authorization"],
      "Bearer test-token-12345678901234567890123456789012",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpSearchService: honest error handling for 503 SEARCH_UNAVAILABLE", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const problem = {
      type: "urn:docfabric:problem:search-unavailable",
      title: "Search service unavailable",
      status: 503,
      code: "SEARCH_UNAVAILABLE",
      traceId: "t-12345",
    };
    return new Response(JSON.stringify(problem), {
      status: 503,
      headers: { "Content-Type": "application/problem+json" },
    });
  }) as typeof fetch;

  try {
    const service = new HttpSearchService("http://127.0.0.1:8080/api/v1");
    await assert.rejects(
      async () => {
        await service.search("proj-1", { q: "test" });
      },
      (err: any) => {
        assert.equal(err.status, 503);
        assert.equal(err.problem?.code, "SEARCH_UNAVAILABLE");
        assert.equal(err.problem?.title, "Search service unavailable");
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FixtureSearchService: filters by text, kind, editorial state and calculates facets", async () => {
  const service = new FixtureSearchService();

  // 1. All results (no filters)
  const all = await service.search("airplm");
  assert.equal(all.total, 4);
  assert.equal(all.items.length, 4);
  assert.equal(all.facets.kinds.document, 1);
  assert.equal(all.facets.kinds.faq, 1);
  assert.equal(all.facets.kinds.api_contract, 1);
  assert.equal(all.facets.kinds.snippet, 1);

  // 2. Kind filter
  const docsOnly = await service.search("airplm", { kind: "document" });
  assert.equal(docsOnly.total, 1);
  assert.equal(docsOnly.items[0].kind, "document");

  // 3. Editorial state filter: API definitions are locale-neutral and have a
  // lifecycle, not an editorial state, so they never match this filter.
  const approvedOnly = await service.search("airplm", {
    editorialState: "approved",
  });
  assert.equal(approvedOnly.total, 2);
  assert.ok(
    approvedOnly.items.every((h) =>
      h.kind === "faq" || h.kind === "snippet"
        ? h.editorialState === "approved"
        : true,
    ),
  );

  // 4. API hits project the latest DefinitionRevision only; they carry no
  // Space, locale, audience or editorial state.
  const apiOnly = await service.search("airplm", { kind: "api_contract" });
  assert.equal(apiOnly.total, 1);
  const apiHit = apiOnly.items[0];
  assert.equal(apiHit.kind, "api_contract");
  assert.equal(apiHit.apiDefinitionId, "api-sso-cb");
  assert.equal(apiHit.definitionRevision, 2);
  assert.equal(apiHit.apiVersion, "1.4.0");
  assert.equal(apiHit.openapiVersion, "3.1.0");
  assert.equal(apiHit.lifecycle, "active");
  assert.equal(apiHit.validationState, "valid");
  assert.equal(apiHit.spaceId, undefined);
  assert.equal(apiHit.locale, undefined);
  assert.equal(apiHit.editorialState, undefined);
  assert.equal(apiHit.audience, undefined);

  // 5. Keyword search
  const queryMatch = await service.search("airplm", { q: "证书" });
  assert.equal(queryMatch.total, 1);
  assert.equal(queryMatch.items[0].kind, "snippet");

  // 6. No match
  const noMatch = await service.search("airplm", {
    q: "nonexistent-query-xyz",
  });
  assert.equal(noMatch.total, 0);
  assert.equal(noMatch.items.length, 0);
});

test("UI Invariants: ProjectSearchView source code enforces prototype corrections", () => {
  const componentPath = path.resolve(
    __dirname,
    "../components/search/ProjectSearchView.tsx",
  );
  const content = fs.readFileSync(componentPath, "utf8");

  // Prototype Correction 1: Never display index technical names or sync internal details
  const forbiddenIndexUid = ["docfabric", "admin", "v1"].join("_");
  const forbiddenEngineName = [
    "M",
    "e",
    "i",
    "l",
    "i",
    "s",
    "e",
    "a",
    "r",
    "c",
    "h",
  ].join("");
  assert.equal(
    content.includes(forbiddenIndexUid),
    false,
    "Component must never leak search index UID to UI",
  );
  assert.equal(
    content.includes(forbiddenEngineName),
    false,
    "Component must never display search engine technical name to business users",
  );

  // Prototype Correction 2: Project Scope label and authorized content explanation
  assert.ok(
    content.includes("项目作用域") &&
      content.includes("仅检索当前用户有权访问的已授权内容"),
    "Component must state project-level authorized scoping",
  );

  // State handling: ListPage / FilterToolbar / AsyncState (loading, error, no-results) / PaginationBar / HitCard
  assert.ok(content.includes("ListPage"), "Uses ListPage pattern");
  assert.ok(
    content.includes("FilterToolbar") || content.includes("filterToolbar"),
    "Uses FilterToolbar pattern",
  );
  assert.ok(content.includes("PaginationBar"), "Uses PaginationBar pattern");
  assert.ok(
    content.includes("AsyncState") &&
      content.includes('state="loading"') &&
      content.includes("error={error}") &&
      content.includes('state="no-results"'),
    "Uses AsyncState for loading, error with retry, and no-results states",
  );
  assert.ok(content.includes("HitCard"), "Includes hit card renderer");
  assert.equal(
    content.includes("dangerouslySetInnerHTML"),
    false,
    "Full search must use safe <mark> token rendering instead of raw HTML injection",
  );
});

test("parseHighlightTokens: splits literal <mark> spans safely without HTML injection", () => {
  assert.deepEqual(parseHighlightTokens(""), []);
  assert.deepEqual(parseHighlightTokens("plain text"), [
    { text: "plain text", highlighted: false },
  ]);
  assert.deepEqual(
    parseHighlightTokens("...在步骤二配置 <mark>DQA</mark> 校验规则..."),
    [
      { text: "...在步骤二配置 ", highlighted: false },
      { text: "DQA", highlighted: true },
      { text: " 校验规则...", highlighted: false },
    ],
  );
  assert.deepEqual(
    parseHighlightTokens(
      "<script>alert(1)</script><mark>SSO</mark><img src=x>",
    ),
    [
      { text: "<script>alert(1)</script>", highlighted: false },
      { text: "SSO", highlighted: true },
      { text: "<img src=x>", highlighted: false },
    ],
  );
  assert.deepEqual(parseHighlightTokens("unclosed <mark>tag"), [
    { text: "unclosed <mark>tag", highlighted: false },
  ]);
});

test("UI Invariants: ProjectQuickSearch uses desktop inline input, anchored popover, and snippet highlights", () => {
  const quickPath = path.resolve(
    __dirname,
    "../components/search/ProjectQuickSearch.tsx",
  );
  const source = fs.readFileSync(quickPath, "utf8");

  assert.ok(
    source.includes('role="search"') && source.includes('role="region"'),
    "Desktop quick search renders an inline search form and anchored results region",
  );
  assert.ok(
    source.includes("HighlightText") &&
      source.includes("hit.highlights.bodyText") &&
      source.includes("hit.bodySnippet"),
    "Quick search renders highlighted titles and body context snippets",
  );
  assert.equal(
    source.includes("dangerouslySetInnerHTML"),
    false,
    "Quick search must not inject raw HTML",
  );
});
