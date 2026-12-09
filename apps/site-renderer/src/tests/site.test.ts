// P3-T010 unit tests: pure reader helpers over a frozen manifest.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicationManifest } from "../types";
import {
  breadcrumbLabel,
  documentBreadcrumb,
  homeGroups,
  localeAlternatives,
  navSections,
  orderedPages,
  prevNext,
  themeStyle,
  themeVars,
  tocOf,
} from "../lib/site.ts";

const document = (
  documentId: string,
  target: string,
  route: string,
  fallback = false,
): PublicationManifest["documents"][number] => ({
  documentId,
  spaceId: "space-1",
  revision: 1,
  locale: { target, actual: fallback ? "en" : target, fallback },
  audience: "Public",
  title: `Doc ${documentId}`,
  route,
  body: {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: `${documentId}-h2`,
        attrs: { level: 2 },
        content: [{ type: "text", text: "章节" }],
      },
    ],
  },
  bindings: { assets: [], snippets: [], documents: [], apis: [] },
});

const manifest: PublicationManifest = {
  schema: "publication",
  version: 1,
  publicationId: "pub-1",
  site: {
    siteId: "site-1",
    projectId: "project-1",
    name: "Help",
    access: { mode: "public" },
  },
  theme: {
    name: "default",
    tokens: {
      primaryColor: "#111111",
      backgroundColor: "#222222",
      textColor: "#333333",
      fontFamily: "system-sans",
    },
  },
  locales: {
    default: "en",
    targets: ["en", "zh"],
    missingTranslation: "fallback-to-default",
  },
  productVersion: { productVersionId: "version-1", label: "v3.0" },
  navigation: [
    {
      targetLocale: "en",
      items: [
        {
          kind: "group",
          id: "g1",
          label: "指南",
          children: [
            {
              kind: "page",
              id: "p1",
              label: "入门",
              target: { kind: "document", documentId: "doc-1" },
            },
            {
              kind: "page",
              id: "p2",
              label: "进阶",
              target: { kind: "document", documentId: "doc-2" },
            },
            {
              kind: "page",
              id: "p3",
              label: "FAQ",
              target: { kind: "faq", faqId: "faq-1" },
            },
          ],
        },
        {
          kind: "group",
          id: "g2",
          label: "嵌套",
          children: [
            {
              kind: "group",
              id: "g3",
              label: "子组",
              children: [
                {
                  kind: "page",
                  id: "p4",
                  label: "深入",
                  target: { kind: "document", documentId: "doc-3" },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  documents: [
    document("doc-1", "en", "/en/doc-1"),
    document("doc-2", "en", "/en/doc-2"),
    document("doc-3", "en", "/en/doc-3"),
    document("doc-1", "zh", "/zh/doc-1"),
  ],
  snippets: [],
  faqs: [],
  apis: [],
  assets: [],
  resolution: { hidden: [], archivedSpaces: [] },
};

test("ordered pages follow navigation order and skip unavailable targets", () => {
  const pages = orderedPages(manifest, "en");
  assert.deepEqual(
    pages.map((page) => page.documentId),
    ["doc-1", "doc-2", "doc-3"],
  );
});

test("prevNext neighbours respect boundaries", () => {
  const pages = orderedPages(manifest, "en");
  assert.deepEqual(prevNext(pages, "/en/doc-1"), {
    prev: null,
    next: pages[1],
  });
  assert.deepEqual(prevNext(pages, "/en/doc-2"), {
    prev: pages[0],
    next: pages[2],
  });
  assert.deepEqual(prevNext(pages, "/en/doc-3"), {
    prev: pages[1],
    next: null,
  });
  assert.deepEqual(prevNext(pages, "/missing"), { prev: null, next: null });
});

test("nav sections keep FAQ entries visible but explicitly unavailable", () => {
  const sections = navSections(manifest, "en");
  assert.deepEqual(
    sections.map((section) => section.label),
    ["指南", "子组"],
  );
  const faq = sections[0].entries.find((entry) => entry.label === "FAQ");
  assert.equal(faq?.kind, "unavailable");
  assert.equal(faq?.targetKind, "faq");
  assert.equal(faq?.route, null);
});

test("P3-T037: document pages nest child pages depth-first", () => {
  const nested = {
    ...manifest,
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "page" as const,
            id: "p1",
            label: "指南",
            target: { kind: "document", documentId: "doc-1" },
            children: [
              {
                kind: "page" as const,
                id: "p1a",
                label: "子页",
                target: { kind: "document", documentId: "doc-2" },
              },
            ],
          },
          {
            kind: "page" as const,
            id: "p3",
            label: "末尾",
            target: { kind: "document", documentId: "doc-3" },
          },
        ],
      },
    ],
  };
  assert.deepEqual(
    orderedPages(nested, "en").map((page) => page.documentId),
    ["doc-1", "doc-2", "doc-3"],
    "parent document precedes its nested children",
  );
  const root = navSections(nested, "en")[0];
  assert.deepEqual(
    root.entries.map((entry) => [entry.label, entry.depth]),
    [
      ["指南", 0],
      ["子页", 1],
      ["末尾", 0],
    ],
  );
  const pages = orderedPages(nested, "en");
  assert.deepEqual(prevNext(pages, "/en/doc-1").next, pages[1]);
  assert.deepEqual(prevNext(pages, "/en/doc-2").next, pages[2]);
});

test("home groups show every group with entries, nested included", () => {
  const groups = homeGroups(manifest, "en");
  assert.deepEqual(
    groups.map((group) => group.label),
    ["指南", "子组"],
  );
});

test("toc collects h2-h4 headings with anchors", () => {
  const headings = tocOf(manifest.documents[0].body.content);
  assert.deepEqual(headings, [{ id: "doc-1-h2", text: "章节", level: 2 }]);
});

test("tocOf attaches computed heading numbers consistent with renderKdocHtml", () => {
  const headings = tocOf([
    {
      type: "heading",
      id: "h-1",
      attrs: { level: 1, numbering: true },
      content: [{ type: "text", text: "第一章" }],
    },
    {
      type: "heading",
      id: "h-2",
      attrs: { level: 2, numbering: true },
      content: [{ type: "text", text: "第一节" }],
    },
    {
      type: "heading",
      id: "h-2-plain",
      attrs: { level: 2 },
      content: [{ type: "text", text: "附录" }],
    },
    {
      type: "heading",
      id: "h-3",
      attrs: { level: 3, numbering: true, numberingStart: 4 },
      content: [{ type: "text", text: "小节" }],
    },
  ]);
  assert.deepEqual(headings, [
    { id: "h-2", text: "第一节", level: 2, number: "1.1" },
    { id: "h-2-plain", text: "附录", level: 2 },
    { id: "h-3", text: "小节", level: 3, number: "1.1.4" },
  ]);
});

test("breadcrumb resolves the outermost containing group", () => {
  assert.equal(breadcrumbLabel(manifest, "en", "doc-3"), "嵌套");
  assert.equal(breadcrumbLabel(manifest, "en", "doc-1"), "指南");
  assert.equal(breadcrumbLabel(manifest, "en", "missing"), null);
});

test("document breadcrumb carries every page ancestor with its route", () => {
  const nested = {
    ...manifest,
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "group" as const,
            id: "g1",
            label: "指南",
            children: [
              {
                kind: "page" as const,
                id: "p1",
                label: "入门",
                target: { kind: "document" as const, documentId: "doc-1" },
                children: [
                  {
                    kind: "page" as const,
                    id: "p1a",
                    label: "子页",
                    target: { kind: "document" as const, documentId: "doc-2" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  assert.deepEqual(documentBreadcrumb(nested, "en", "doc-1"), [
    { label: "指南", route: null },
  ]);
  assert.deepEqual(documentBreadcrumb(nested, "en", "doc-2"), [
    { label: "指南", route: null },
    { label: "入门", route: "/en/doc-1" },
  ]);
  assert.deepEqual(documentBreadcrumb(nested, "en", "missing"), []);
});

test("locale alternatives expose variants, fallback and missing translations", () => {
  const alternatives = localeAlternatives(manifest, manifest.documents[0]);
  assert.deepEqual(alternatives, [
    { locale: "zh", route: "/zh/doc-1", fallback: false },
  ]);
  const missing = localeAlternatives(manifest, manifest.documents[1]);
  assert.deepEqual(missing, [{ locale: "zh", route: null, fallback: false }]);
});

test("theme mapping prefers the full token set and never fabricates", () => {
  const full = themeVars({
    brandPrimary: "#123456",
    pageBackground: "#FFFFFF",
    bodyText: "#234567",
    bodyLink: "#123456",
    sidebarBackground: "#F8FAFC",
    mutedText: "#64748B",
    borderDivider: "#E2E8F0",
    containerBackground: "#F1F5F9",
    fontFamily: "monospace",
  });
  assert.equal(full["--reader-brand"], "#123456");
  assert.match(full["--reader-font"] ?? "", /monospace/i);
  // Fixture mode (null theme) falls back to the frozen baseline palette.
  const baseline = themeVars(null);
  assert.equal(baseline["--reader-brand"], "#1A5E48");
  assert.equal(themeStyle(null).includes("--reader-brand:#1A5E48"), true);
});
