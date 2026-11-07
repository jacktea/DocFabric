import test from "node:test";
import assert from "node:assert/strict";
import type { FaqPayload, PublicationManifest } from "../types.ts";
import {
  faqCategoryCounts,
  faqCategoryFilterKey,
  faqChips,
  faqEntriesForLocale,
  faqIndexRoute,
} from "../lib/site.ts";

const faqPayload = (
  faqId: string,
  categories: FaqPayload["categories"],
): FaqPayload => ({
  schema: "faq-payload",
  version: 1,
  projectId: "project-1",
  faqId,
  revision: 1,
  locale: { target: "en", actual: "en", fallback: false },
  question: `Question ${faqId}`,
  audience: "Public",
  applicableProductVersionIds: [],
  answer: {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p1",
        content: [{ type: "text", text: `Answer ${faqId}` }],
      },
    ],
  },
  bindings: { assets: [], snippets: [], documents: [], apis: [] },
  categories,
});

const manifest = {
  schema: "publication",
  version: 1,
  publicationId: "pub-1",
  site: {
    siteId: "site-1",
    projectId: "project-1",
    name: "FAQ",
    access: { mode: "public" },
  },
  theme: { name: "Default", tokens: {} },
  locales: {
    default: "en",
    targets: ["en", "zh-CN"],
    missingTranslation: "hide",
  },
  productVersion: null,
  navigation: [
    { targetLocale: "en", items: [] },
    { targetLocale: "zh-CN", items: [] },
  ],
  documents: [],
  snippets: [],
  faqs: [
    {
      scope: "project",
      projectId: "project-1",
      faqId: "faq-a",
      revision: 1,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: "How do I start?",
      route: "/en/faq/faq-aaaa",
      payload: {
        path: "faqs/faq-a/r1-en.json",
        sha256: "a".repeat(64),
        mediaType: "application/json",
      },
    },
    {
      scope: "project",
      projectId: "project-1",
      faqId: "faq-b",
      revision: 1,
      locale: { target: "en", actual: "zh-CN", fallback: true },
      audience: "Customer",
      title: "What is included?",
      route: "/en/faq/faq-bbbb",
      payload: {
        path: "faqs/faq-b/r1-en.json",
        sha256: "b".repeat(64),
        mediaType: "application/json",
      },
    },
  ],
  apis: [],
  assets: [],
  resolution: { hidden: [], archivedSpaces: [] },
} as PublicationManifest;

test("FAQ entries and index route follow the pinned manifest, per target locale", () => {
  assert.equal(faqEntriesForLocale(manifest, "en").length, 2);
  assert.equal(faqEntriesForLocale(manifest, "zh-CN").length, 0);
  assert.equal(faqIndexRoute(manifest, "en"), "/en/faq");
  assert.equal(faqIndexRoute(manifest, "zh-CN"), null);
});

test("category counts derive from the same payload set and deduplicate FAQs", () => {
  const payloads = [
    faqPayload("faq-a", [
      { categoryId: "cat-1", name: "Getting started", sortOrder: 0 },
    ]),
    faqPayload("faq-b", [
      { categoryId: "cat-1", name: "Getting started", sortOrder: 0 },
      { categoryId: "cat-2", name: "Guides", sortOrder: 1 },
    ]),
  ];
  const counts = faqCategoryCounts(payloads);
  assert.deepEqual(
    counts.map((c) => [c.name, c.count]),
    [
      ["Getting started", 2],
      ["Guides", 1],
    ],
  );
  assert.notEqual(counts[0].key, "cat-1");
  assert.equal(counts[0].key, faqCategoryFilterKey("cat-1"));
  assert.equal(
    faqChips(payloads[1])
      .map((c) => c.name)
      .join(","),
    "Getting started,Guides",
  );
});

test("category filter keys are stable but never expose the internal id", () => {
  assert.equal(faqCategoryFilterKey("cat-1"), faqCategoryFilterKey("cat-1"));
  assert.notEqual(faqCategoryFilterKey("cat-1"), faqCategoryFilterKey("cat-2"));
  assert.ok(!faqCategoryFilterKey("cat-1").includes("cat-1"));
});
