// P2-T140 regression tests: unified reading stream vs wide canvas, FAQ
// standard-width centering without document tree or duplicate search form,
// semantic <h1> on search page, denoised 5 home templates, Header mobile CSS
// truncation / native <select> styling, and elimination of <= 11px micro-type.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import { getRepositoryRoot } from "../lib/loader.ts";
import { denialHtml } from "../lib/private.ts";

const repoRoot = getRepositoryRoot();
const rendererSrc = path.join(repoRoot, "apps/site-renderer/src");

test("P2-T140: reader CSS and denial templates enforce >= 12px minimum font size", () => {
  const styleFiles = [
    path.join(rendererSrc, "styles/reader.css"),
    path.join(rendererSrc, "styles/api.css"),
    path.join(rendererSrc, "styles/interactions.css"),
    path.join(rendererSrc, "lib/private.ts"),
  ];
  for (const filePath of styleFiles) {
    const css = fs.readFileSync(filePath, "utf8");
    const sub12Matches = css.match(
      /font-size\s*:\s*(?:0?\.(?:625|6875|70|72)rem|(?:[1-9]|10|11)px)\b/g,
    );
    assert.equal(
      sub12Matches,
      null,
      `${path.basename(filePath)} must not declare <= 11px font-size: ${JSON.stringify(sub12Matches)}`,
    );
  }

  const readerCss = fs.readFileSync(
    path.join(rendererSrc, "styles/reader.css"),
    "utf8",
  );
  assert.ok(
    !readerCss.includes(".faq-eyebrow"),
    "reader.css removes dead .faq-eyebrow rule",
  );
  assert.ok(
    !readerCss.includes(".faq-hero"),
    "reader.css removes dead .faq-hero rule",
  );
  assert.match(
    readerCss,
    /\.brand-name\s*\{[^}]*text-overflow:\s*ellipsis/,
    "brand name uses CSS truncation rather than string slicing",
  );
  assert.match(
    readerCss,
    /\.locale-switcher:has\(\.locale-select:focus-visible\)/,
    "native locale <select> exposes unified focus-visible ring",
  );
  assert.match(
    readerCss,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)/,
    "reader.css honors prefers-reduced-motion",
  );
});

test("P2-T140: SSG normal and reader-v3 outputs enforce reading grid, search h1, and wide API canvas", () => {
  const normalDist = ensureSiteRendererBuild({
    mode: "fixture",
    fixture: "normal",
  });
  const searchHtml = fs.readFileSync(
    path.join(normalDist, "search/index.html"),
    "utf8",
  );
  assert.equal((searchHtml.match(/<h1\b/g) ?? []).length, 1);
  assert.ok(!searchHtml.includes("article-container-wide"));
  assert.match(
    searchHtml,
    /<header class="article-header search-header">\s*<h1 class="article-title">/,
  );

  const apiHtml = fs.readFileSync(
    path.join(normalDist, "en/v1/api-users/index.html"),
    "utf8",
  );
  assert.ok(
    apiHtml.includes("article-container-wide"),
    "API reference retains 1200px wide canvas",
  );

  const v3Dist = ensureSiteRendererBuild({
    mode: "fixture",
    fixture: "reader-v3",
  });
  const faqIndexHtml = fs.readFileSync(
    path.join(v3Dist, "en/faq/index.html"),
    "utf8",
  );
  assert.equal((faqIndexHtml.match(/<h1\b/g) ?? []).length, 1);
  assert.ok(!faqIndexHtml.includes("article-container-wide"));
  assert.ok(!faqIndexHtml.includes('id="reader-nav"'));
  assert.ok(!faqIndexHtml.includes("faq-eyebrow"));
  assert.ok(!faqIndexHtml.includes("faq-search-form"));
  assert.ok(faqIndexHtml.includes("data-faq-inline-filter"));
  assert.match(faqIndexHtml, /data-faq-global-search/);
  assert.match(faqIndexHtml, /\/search\?kind=faq/);

  const faqDetailHtml = fs.readFileSync(
    path.join(v3Dist, "en/faq/sign-in/index.html"),
    "utf8",
  );
  assert.equal((faqDetailHtml.match(/<h1\b/g) ?? []).length, 1);
  assert.ok(!faqDetailHtml.includes("article-container-wide"));
  assert.ok(!faqDetailHtml.includes('id="reader-nav"'));
});

test("P2-T140: restricted 401/403 denial pages stay >= 12px and carry a single semantic h1", () => {
  for (const status of [401, 403, 404]) {
    const html = denialHtml(status, null, "/en/guide");
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
    assert.ok(!/\.6875rem|\.625rem/.test(html));
  }
});
