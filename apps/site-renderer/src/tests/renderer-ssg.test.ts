import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { getRepositoryRoot } from "../lib/loader.ts";

const distDir = path.join(getRepositoryRoot(), "apps/site-renderer/dist");
const siteRendererDir = path.join(getRepositoryRoot(), "apps/site-renderer");

before(() => {
  // A fresh checkout has no dist; always build the normal fixture before assertions.
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "normal" },
  });
});

test("Static Site Generation (SSG) Output Verification", () => {
  // 1. The home page is a real Help Center landing page linking the docs.
  const indexPath = path.join(distDir, "index.html");
  assert.ok(fs.existsSync(indexPath), "dist/index.html must exist");
  const indexHtml = fs.readFileSync(indexPath, "utf8");
  assert.ok(
    indexHtml.includes("/en/v1/getting-started"),
    "home page must link the first document",
  );
  assert.ok(
    indexHtml.includes("Browse the documentation"),
    "home page must render the category card section",
  );
  // P4-T005 delivered reader search: the hero entry links the search page.
  assert.ok(
    indexHtml.includes('href="/search"'),
    "home page must link the reader search page",
  );
  assert.ok(
    !indexHtml.includes("暂未开放"),
    "home page must not claim search is unavailable any more",
  );

  // 2. Verify all 6 documents and 1 API page exist in normal build
  const expectedPages = [
    "en/v1/getting-started/index.html",
    "en/v1/user-guide/index.html",
    "en/v1/create-user/index.html",
    "zh-CN/v1/getting-started/index.html",
    "zh-CN/v1/user-guide/index.html",
    "zh-CN/v1/create-user/index.html",
    "en/v1/api-users/index.html",
  ];

  for (const page of expectedPages) {
    const pagePath = path.join(distDir, page);
    assert.ok(
      fs.existsSync(pagePath),
      `Static page ${page} must exist in dist`,
    );
  }

  // 3. Verify static assets exist in dist and have bitwise identical sha256
  const svgDist = path.join(distDir, "assets/airplm-users-v2.svg");
  assert.ok(fs.existsSync(svgDist), "SVG asset must be copied to dist");
  const svgBuffer = fs.readFileSync(svgDist);
  const svgHash = crypto.createHash("sha256").update(svgBuffer).digest("hex");
  assert.equal(
    svgHash,
    "1aab78e1ead122b128b251be41384420fb772c833c97c72e354bcd1e2710b6e5",
  );

  const apiPayloadDist = path.join(distDir, "api/airplm-users-r9-en.json");
  assert.ok(
    fs.existsSync(apiPayloadDist),
    "API payload must be copied to dist",
  );
  const apiBuffer = fs.readFileSync(apiPayloadDist);
  const apiHash = crypto.createHash("sha256").update(apiBuffer).digest("hex");
  assert.equal(
    apiHash,
    "0e669f7f3850bc109052438fe0f4ceb899e524dc004cca9ed8f90276078890ec",
  );
});

test("Reader Layout, Branding & Navigation Invariants", () => {
  const gsPath = path.join(distDir, "en/v1/getting-started/index.html");
  const gsHtml = fs.readFileSync(gsPath, "utf8");

  // Brand without retired product version badge
  assert.ok(
    gsHtml.includes("AirPLM Help Center"),
    "Must include site brand name",
  );
  assert.ok(
    !gsHtml.includes("AirPLM 1.0") &&
      !gsHtml.includes("version-badge") &&
      !gsHtml.includes("适用版本"),
    "Reader article must not render retired product version badges or labels",
  );
  const homeHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  assert.ok(
    !homeHtml.includes("hero-version") && !homeHtml.includes("AirPLM 1.0"),
    "Reader home must not render retired product version markers",
  );

  // Navigation tree
  assert.ok(gsHtml.includes("Get started"), "Must render navigation group");
  assert.ok(
    gsHtml.includes("/en/v1/getting-started"),
    "Must render navigation page link",
  );
  assert.ok(
    gsHtml.includes("/en/v1/user-guide"),
    "Must render user guide link",
  );

  // Active page indicator (P3-T041: the tree link is `nav-link` and also
  // carries aria-current, ADR-058 §D6.1).
  assert.ok(
    gsHtml.includes('class="nav-link active" aria-current="page"'),
    "Must mark active page in navigation",
  );

  // P4-T005: the header search entry links the delivered reader search page.
  assert.ok(
    gsHtml.includes('href="/search"'),
    "Must link the reader search page from the header",
  );

  // Locale switcher
  assert.ok(gsHtml.includes("locale-switcher"), "Must include locale switcher");
  assert.ok(
    gsHtml.includes("/zh-CN/v1/getting-started"),
    "Locale switcher must point to target locale equivalent route",
  );

  // Reader isolation: no admin shell, no internal identity leakage.
  for (const banned of [
    "documentId",
    "data-document-id",
    "data-snippet-id",
    "data-snippet-revision",
    "data-asset-version",
    "accessMode",
    "siteId",
  ]) {
    assert.ok(!gsHtml.includes(banned), `reader page must not leak ${banned}`);
  }
});

test("Content Rendering: Headings, Callout, Steps and References", () => {
  const gsPath = path.join(distDir, "en/v1/getting-started/index.html");
  const gsHtml = fs.readFileSync(gsPath, "utf8");

  // Heading with ID
  assert.ok(
    gsHtml.includes('id="overview"'),
    "Must render heading with ID for TOC",
  );

  // Callout
  assert.ok(
    gsHtml.includes('data-kind="info"'),
    "Must render info callout block",
  );

  // Steps
  assert.ok(gsHtml.includes("kdoc-steps"), "Must render steps container");
  assert.ok(gsHtml.includes('id="open-guide"'), "Must render step items");

  // Snippet expansion renders the exact pinned revision body without exposing
  // internal snippet identity or revision numbers.
  assert.ok(gsHtml.includes("kdoc-snippet"), "Must render snippet block");
  assert.ok(
    gsHtml.includes("AirPLM sample names and email addresses are fictional."),
    "Must render snippet body",
  );

  // DocumentRef
  assert.ok(
    gsHtml.includes('href="/en/v1/user-guide#overview"'),
    "Must resolve documentRef to exact target route and anchor",
  );
  assert.ok(
    gsHtml.includes("User Guide"),
    "Must display target document title",
  );
});

test("Image AltText Override and Exact Asset Versioning", () => {
  // Case 1: user-guide uses asset defaultAltText
  const ugHtml = fs.readFileSync(
    path.join(distDir, "en/v1/user-guide/index.html"),
    "utf8",
  );
  assert.ok(
    ugHtml.includes('alt="AirPLM sample user management screen"'),
    "User guide must render defaultAltText when altText is omitted in binding",
  );
  assert.ok(
    ugHtml.includes("assets/airplm-users-v2.svg"),
    "User guide must reference the pinned v2 asset bytes",
  );

  // Case 2: create-user en uses overridden altText
  const cuEnHtml = fs.readFileSync(
    path.join(distDir, "en/v1/create-user/index.html"),
    "utf8",
  );
  assert.ok(
    cuEnHtml.includes(
      'alt="Create user button at the top right of the AirPLM user list"',
    ),
    "Create user (en) must render overridden altText from binding",
  );

  // Case 3: create-user zh-CN uses overridden altText
  const cuZhHtml = fs.readFileSync(
    path.join(distDir, "zh-CN/v1/create-user/index.html"),
    "utf8",
  );
  assert.ok(
    cuZhHtml.includes('alt="AirPLM 用户列表右上角的创建用户按钮"'),
    "Create user (zh-CN) must render localized overridden altText from binding",
  );
});

test("Developer Portal API Reference renders the fixed contract only", () => {
  const apiPath = path.join(distDir, "en/v1/api-users/index.html");
  assert.ok(fs.existsSync(apiPath), "API detail page must exist");
  const apiHtml = fs.readFileSync(apiPath, "utf8");

  assert.ok(apiHtml.includes('data-test="api-reference"'));
  assert.ok(apiHtml.includes("AirPLM Users API"), "API page must render title");
  assert.ok(apiHtml.includes("2026-01"), "API page must render apiVersion");
  assert.ok(apiHtml.includes("OpenAPI 3.1.0"));
  // The API page shell is English because the pinned contract is en.
  assert.ok(apiHtml.includes("Valid"));
  assert.ok(apiHtml.includes("CreateUserRequest"), "schema names must render");
  assert.ok(apiHtml.includes("users.write"), "security scopes must render");
  assert.ok(apiHtml.includes("locale"), "query parameters must render");
  assert.ok(
    apiHtml.includes("JavaScript (Fetch)"),
    "language tabs must render",
  );
  assert.ok(apiHtml.includes("Python (Requests)"));
  assert.ok(apiHtml.includes("Copy"), "copy action must render");

  // The page never exposes platform identity or an admin/editor shell.
  for (const banned of [
    "apiDefinitionId",
    "definitionRevision",
    "publicationId",
    "siteId",
    "projectId",
    "Developer Portal 阶段开放",
    "Try It",
    "后台",
    "工作台",
  ]) {
    assert.ok(!apiHtml.includes(banned), `API page must not contain ${banned}`);
  }

  // The legacy offline demo route has no invented .../api catalog page.
  assert.ok(
    !fs.existsSync(path.join(distDir, "en/v1/api/index.html")),
    "legacy demo route must not fabricate an API catalog",
  );
  // Header links the first API when no catalog route is derivable.
  assert.ok(apiHtml.includes('href="/en/v1/api-users"'));
});

test("Reader Search Page: honest offline shell in fixture mode", () => {
  // The /search page ships the real search shell in every mode. The offline
  // demo has no search service, so the page must say so and must never fake
  // results; a live deployment binds its gateway at build time only.
  const searchPath = path.join(distDir, "search/index.html");
  assert.ok(fs.existsSync(searchPath), "dist/search/index.html must exist");
  const searchHtml = fs.readFileSync(searchPath, "utf8");
  assert.ok(
    searchHtml.includes('data-test="search-page"'),
    "search page shell must render",
  );
  assert.ok(
    searchHtml.includes('data-test="search-offline"'),
    "fixture mode must state that the offline demo has no search service",
  );
  assert.ok(
    !searchHtml.includes('data-test="search-hit"'),
    "fixture mode must never render fake search hits",
  );
  // The search page is a reader surface: no internal identity is baked in.
  // Engine-directive literals are already forbidden on the whole
  // apps/packages tree by the browser-isolation scan, so they are not spelled
  // out anywhere in this file.
  for (const banned of [
    "documentId",
    "publicationId",
    'aria-label="适用版本"',
    "version-badge",
    "适用版本由当前发布固定",
  ]) {
    assert.ok(
      !searchHtml.includes(banned),
      `search page must not contain ${banned}`,
    );
  }
});

test("Fallback and Hide Fixture SSG Verification", () => {
  // Test fallback fixture rendering
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "fallback" },
  });

  const fbCuHtml = fs.readFileSync(
    path.join(distDir, "zh-CN/v1/create-user/index.html"),
    "utf8",
  );
  assert.ok(
    fbCuHtml.includes('data-test="fallback-alert"'),
    "Fallback page must display fallback alert banner",
  );
  assert.ok(
    fbCuHtml.includes("未翻译内容（显式回退）"),
    "Fallback page must show untranslated warning notice",
  );
  assert.ok(
    fbCuHtml.includes("This article walks through entering a new user"),
    "Fallback page renders actual en r3 content under zh-CN target route",
  );

  // Test hide fixture rendering
  // Clear dist before testing hide
  fs.rmSync(distDir, { recursive: true, force: true });
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "hide" },
  });

  assert.ok(
    !fs.existsSync(path.join(distDir, "zh-CN/v1/create-user/index.html")),
    "Hidden document must NOT be rendered in static output",
  );
  assert.ok(
    fs.existsSync(path.join(distDir, "en/v1/create-user/index.html")),
    "English document must still be rendered when only zh-CN is hidden",
  );

  // Re-build normal fixture so dist stays in standard state
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "normal" },
  });
});

test("P2-T084: Publication V3 & FAQ V3 SSG Verification", () => {
  fs.rmSync(distDir, { recursive: true, force: true });
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "reader-v3" },
  });

  const guideHtml = fs.readFileSync(
    path.join(distDir, "en/v1/guide/index.html"),
    "utf8",
  );
  assert.ok(guideHtml.includes("Guide body"), "V3 document body must render");
  assert.ok(
    guideHtml.includes("Frozen target text"),
    "V3 available documentRef excerpt must render",
  );
  assert.ok(
    !guideHtml.includes("version-badge") &&
      !guideHtml.includes("适用版本") &&
      !guideHtml.includes("hero-version"),
    "V3 document page must not render retired product version markers",
  );

  const faqHtml = fs.readFileSync(
    path.join(distDir, "en/faq/sign-in/index.html"),
    "utf8",
  );
  assert.ok(faqHtml.includes("How do I sign in?"), "V3 FAQ title must render");
  assert.ok(
    faqHtml.includes("Use your organization email address or SSO provider."),
    "V3 FAQ payload answer must render",
  );
  assert.ok(faqHtml.includes("Account"), "V3 FAQ category chip must render");
  assert.ok(
    !faqHtml.includes("适用版本") && !faqHtml.includes("version-badge"),
    "V3 FAQ page must not render retired product version markers",
  );

  // Re-build normal fixture so dist stays in standard state
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: { ...process.env, DOCFABRIC_FIXTURE: "normal" },
  });
});
