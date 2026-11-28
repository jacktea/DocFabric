// Reader shell (chrome) i18n: the Publication contract localizes content only,
// so the surrounding navigation, search, QA and API labels must follow the
// Locale the page is read in. These tests pin the mapping, the dictionary shape
// and the places that resolved a label from the wrong Locale before.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  READER_UI_LOCALES,
  readerMessages,
  resolveUiLocale,
  uiLocaleOf,
  UI_LOCALE_DATA_ATTR,
} from "../lib/readerI18n.ts";
import { templateDefaults } from "../lib/templateCopy.ts";
import { securityLabel, validationStateLabel } from "../lib/api.ts";
import { describeReaderQaHttpError } from "../lib/readerQa.ts";
import { groupQuickItems, type QuickSearchItem } from "../lib/quickSearch.ts";
import { renderNavTreeHtml, unavailableTitle } from "../lib/navTree.ts";
import { treePublication } from "./p3-t041-harness.ts";

test("every target Locale maps onto one of the shipped shell Locales", () => {
  assert.deepEqual([...READER_UI_LOCALES], ["en", "zh-CN"]);
  // Chinese variants share one shell; everything else reads in English.
  for (const chinese of ["zh", "zh-CN", "zh-Hans", "zh-TW", "ZH-cn"]) {
    assert.equal(resolveUiLocale(chinese), "zh-CN", chinese);
  }
  for (const english of ["en", "en-US", "en-GB", "fr", "ja-JP", "pt-BR"]) {
    assert.equal(resolveUiLocale(english), "en", english);
  }
  assert.equal(resolveUiLocale(null), "en");
  assert.equal(resolveUiLocale(""), "en");
});

test("both dictionaries share one shape, so no Locale can silently miss a key", () => {
  const shape = (value: unknown): unknown => {
    if (typeof value === "function") return "fn";
    if (Array.isArray(value)) return value.map(shape);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .sort()
          .map((key) => [key, shape((value as Record<string, unknown>)[key])]),
      );
    }
    return typeof value;
  };
  assert.deepEqual(shape(readerMessages("zh-CN")), shape(readerMessages("en")));
});

test("template preset copy follows the Site's default Locale", () => {
  assert.equal(
    templateDefaults("help-center", "en").defaultSubtitle,
    "Help center",
  );
  assert.equal(
    templateDefaults("help-center", "zh-CN").defaultSubtitle,
    "帮助中心",
  );
  assert.equal(
    templateDefaults("developer-portal", "en").heroTitle("Acme"),
    "Build and integrate with Acme",
  );
  // An unknown template key falls back to help-center instead of undefined.
  assert.equal(templateDefaults("retired-template", "en").label, "Help center");
});

test("shell Locale of a rendered page is read from the html marker", () => {
  const element = (value: string | null) =>
    ({
      getAttribute: (name: string) =>
        name === UI_LOCALE_DATA_ATTR ? value : null,
    }) as unknown as Element;
  assert.equal(uiLocaleOf(element("zh-CN")), "zh-CN");
  assert.equal(uiLocaleOf(element("en")), "en");
  assert.equal(uiLocaleOf(element(null)), "en");
  assert.equal(uiLocaleOf(undefined), "en");
});

test("navigation chrome, palette groups and QA notices speak the Locale", () => {
  assert.equal(
    unavailableTitle("faq", "en"),
    "Open FAQ entries from the site FAQ page",
  );
  assert.equal(unavailableTitle("faq", "zh-CN"), "请通过站点 FAQ 导航进入");
  assert.equal(
    readerMessages("en").navTree.foldAria("Guide"),
    "Expand or fold the subpages of Guide",
  );

  const rows: QuickSearchItem[] = [
    {
      kind: "document",
      title: "Guide",
      subtitle: "",
      route: "/en/guide",
      locale: "en",
    },
    {
      kind: "heading",
      title: "Install",
      subtitle: "Guide",
      route: "/en/guide#install",
      locale: "en",
    },
  ];
  assert.deepEqual(
    groupQuickItems(rows, "en").map((group) => group.label),
    ["Documents", "Sections"],
  );
  assert.deepEqual(
    groupQuickItems(rows, "zh-CN").map((group) => group.label),
    ["文档", "章节"],
  );

  assert.equal(
    describeReaderQaHttpError(401, "UNAUTHENTICATED", undefined, "en").message,
    "Sign in to use AI answers. Please sign in with your organization account first.",
  );
  assert.equal(
    describeReaderQaHttpError(429, "AI_RATE_LIMITED", 9, "zh-CN").message,
    "提问过于频繁，请在 9 秒后再试。",
  );
});

test("API reference chrome labels follow the Locale without touching contract facts", () => {
  assert.equal(validationStateLabel("valid", "en"), "Valid");
  assert.equal(validationStateLabel("valid", "zh-CN"), "校验通过");
  assert.equal(
    securityLabel(
      {
        method: "GET",
        path: "/ping",
        operationId: null,
        summary: null,
        description: null,
        deprecated: false,
        tags: [],
        parameters: [],
        requestBody: null,
        responses: [],
        security: [],
        securityExplicit: true,
      },
      [],
      "en",
    ),
    "Explicitly disabled (security: [])",
  );
});

test("a rendered tree carries the shell Locale into its fold and state labels", () => {
  const manifest = treePublication({ siteId: "site_i18n" }).manifest;
  const tree = [
    {
      id: "root",
      label: null,
      children: [
        {
          kind: "page" as const,
          id: "guide",
          label: "Guide",
          route: "/en/guide",
          children: [
            {
              kind: "page" as const,
              id: "faq",
              label: "Reset password",
              route: null,
              targetKind: "faq" as const,
              children: [],
            },
          ],
        },
      ],
    },
  ];
  const english = renderNavTreeHtml(tree, {
    idPrefix: "nav",
    mountPrefix: "",
    currentRoute: "/en/guide",
    locale: "en",
  });
  assert.match(english, /aria-label="Expand or fold the subpages of Guide"/);
  assert.match(english, /title="Open FAQ entries from the site FAQ page"/);

  // An explicit zh-CN page keeps the Chinese state labels.
  const chinese = renderNavTreeHtml(tree, {
    idPrefix: "nav",
    mountPrefix: "",
    currentRoute: "/en/guide",
    locale: "zh-CN",
  });
  assert.match(chinese, /aria-label="展开或折叠 Guide 的子文档"/);
  assert.match(chinese, /title="请通过站点 FAQ 导航进入"/);
  assert.ok(manifest.locales.default === "en");
});
