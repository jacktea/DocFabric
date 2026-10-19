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
  // 1. Verify index.html exists
  const indexPath = path.join(distDir, "index.html");
  assert.ok(fs.existsSync(indexPath), "dist/index.html must exist");
  const indexHtml = fs.readFileSync(indexPath, "utf8");
  assert.ok(
    indexHtml.includes("/en/v1/getting-started"),
    "index.html should redirect to default route",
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

  const apiPayloadDist = path.join(distDir, "api/airplm-users-r9.txt");
  assert.ok(
    fs.existsSync(apiPayloadDist),
    "API payload must be copied to dist",
  );
  const apiBuffer = fs.readFileSync(apiPayloadDist);
  const apiHash = crypto.createHash("sha256").update(apiBuffer).digest("hex");
  assert.equal(
    apiHash,
    "5536b96b37915cbe5c36d2cf939a45e34eb3931c03d29acb67520721fdd1e993",
  );
});

test("Reader Layout, Branding & Navigation Invariants", () => {
  const gsPath = path.join(distDir, "en/v1/getting-started/index.html");
  const gsHtml = fs.readFileSync(gsPath, "utf8");

  // Brand and version
  assert.ok(
    gsHtml.includes("AirPLM Help Center"),
    "Must include site brand name",
  );
  assert.ok(
    gsHtml.includes("AirPLM 1.0"),
    "Must include product version label",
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

  // Active page indicator
  assert.ok(
    gsHtml.includes('class="active"'),
    "Must mark active page in navigation",
  );

  // Search box placeholder
  assert.ok(
    gsHtml.includes("搜索文档、API 术语"),
    "Must include search placeholder",
  );

  // Locale switcher
  assert.ok(gsHtml.includes("locale-switcher"), "Must include locale switcher");
  assert.ok(
    gsHtml.includes("/zh-CN/v1/getting-started"),
    "Locale switcher must point to target locale equivalent route",
  );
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

  // Snippet pinned note r2
  assert.ok(
    gsHtml.includes('data-snippet-id="airplm-sample-data"'),
    "Must render snippet card",
  );
  assert.ok(
    gsHtml.includes('data-snippet-revision="2"'),
    "Must render snippet with exact pinned revision r2",
  );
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
    ugHtml.includes('data-asset-version="2"'),
    "Must bind asset version 2",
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

test("API Reference Page & Payload Rendering", () => {
  const apiHtml = fs.readFileSync(
    path.join(distDir, "en/v1/api-users/index.html"),
    "utf8",
  );

  assert.ok(
    apiHtml.includes("Users API placeholder"),
    "API page must render title",
  );
  assert.ok(
    apiHtml.includes("API 版本: 2026-01"),
    "API page must render apiVersion",
  );
  assert.ok(
    apiHtml.includes("修订: r9"),
    "API page must render definitionRevision r9",
  );
  assert.ok(
    apiHtml.includes("AirPLM Users API — Definition Revision 9"),
    "API page must display payload text",
  );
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
