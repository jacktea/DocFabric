import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderKdocHtml } from "@docfabric/kdoc-renderer";
import {
  SITE_TEMPLATE_CATALOG,
  SITE_TEMPLATE_KEYS,
  appearanceDiffItems,
  appearanceEqual,
  appearanceForSave,
  defaultSiteAppearance,
  describeSiteThemeProblem,
  effectiveDarkThemeTokens,
  effectiveThemeTokens,
  emptyOverrides,
  isSafeAppearanceUrl,
  normalizeSiteAppearance,
  resolveTemplatePreset,
  themeRatio,
  validateSiteThemeDraft,
} from "../components/sites/siteTheme.ts";
import {
  buildPreviewNavTree,
  collectPreviewAncestorKeys,
} from "../components/sites/previewNavTree.ts";
import { HttpSiteService } from "../services/siteService.ts";
import type {
  PreviewDocument,
  PreviewNavigation,
} from "../components/sites/sitePreview.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

test("P3-T042: 5 template catalog defines distinct dual-mode WCAG AA palettes and defaults", () => {
  assert.deepEqual(SITE_TEMPLATE_KEYS, [
    "help-center",
    "developer-portal",
    "internal-knowledge",
    "partner-portal",
    "blank",
  ]);
  const lightBrands = new Set(
    SITE_TEMPLATE_KEYS.map(
      (k) => SITE_TEMPLATE_CATALOG[k].lightTokens.brandPrimary,
    ),
  );
  const darkBrands = new Set(
    SITE_TEMPLATE_KEYS.map(
      (k) => SITE_TEMPLATE_CATALOG[k].darkTokens.brandPrimary,
    ),
  );
  assert.equal(lightBrands.size, 5);
  assert.equal(darkBrands.size, 5);

  for (const key of SITE_TEMPLATE_KEYS) {
    const def = SITE_TEMPLATE_CATALOG[key];
    assert.ok(
      themeRatio(def.lightTokens.bodyText, def.lightTokens.pageBackground) >=
        4.5,
      `${key} light bodyText contrast`,
    );
    assert.ok(
      themeRatio(def.darkTokens.bodyText, def.darkTokens.pageBackground) >= 4.5,
      `${key} dark bodyText contrast`,
    );
    assert.ok(
      themeRatio(
        def.darkTokens.brandPrimary,
        def.darkTokens.containerBackground,
      ) >= 4.5,
      `${key} dark brandPrimary contrast`,
    );
  }
  assert.equal(SITE_TEMPLATE_CATALOG.blank.recommendedHomeMode, "first-doc");
  assert.equal(
    SITE_TEMPLATE_CATALOG["developer-portal"].recommendedWidth,
    "wide",
  );

  const unknown = resolveTemplatePreset("legacy-pine");
  assert.equal(unknown.recognized, false);
  assert.equal(unknown.lightTokens.brandPrimary, "#4338CA");
});

test("P3-T042: dark-mode adaptation lifts low-luminance brandPrimary to >= 4.5:1 while preserving dark surfaces", () => {
  const preset = resolveTemplatePreset("help-center");
  const darkTokens = effectiveDarkThemeTokens(
    { ...emptyOverrides(), brandPrimary: "#111827", pageBackground: "#FFFFFF" },
    preset.darkTokens,
  );
  assert.equal(darkTokens.pageBackground, preset.darkTokens.pageBackground);
  assert.equal(darkTokens.bodyText, preset.darkTokens.bodyText);
  assert.notEqual(darkTokens.brandPrimary, "#111827");
  assert.ok(
    themeRatio(darkTokens.brandPrimary, darkTokens.containerBackground) >= 4.5,
  );
  assert.ok(
    themeRatio(darkTokens.brandPrimary, darkTokens.pageBackground) >= 4.5,
  );
  const lightTokens = effectiveThemeTokens(
    { ...emptyOverrides(), brandPrimary: "#111827" },
    preset.lightTokens,
  );
  assert.equal(lightTokens.brandPrimary, "#111827");
});

test("P3-T042: appearance defaults, equality, validation and safe URL checks enforce closed schema", () => {
  const blankDefault = defaultSiteAppearance("blank");
  assert.equal(blankDefault.homeMode, "first-doc");
  assert.equal(blankDefault.colorMode, "light");

  const devDefault = defaultSiteAppearance("developer-portal");
  assert.equal(devDefault.contentWidth, "wide");
  assert.equal(devDefault.homeMode, "portal");

  assert.equal(isSafeAppearanceUrl("/"), true);
  assert.equal(isSafeAppearanceUrl("/zh-CN/guide"), true);
  assert.equal(isSafeAppearanceUrl("https://docs.example.com/path"), true);
  assert.equal(isSafeAppearanceUrl("javascript:alert(1)"), false);
  assert.equal(isSafeAppearanceUrl("data:text/html,hi"), false);
  assert.equal(isSafeAppearanceUrl("//evil.example.com"), false);

  const normalizedA = normalizeSiteAppearance(
    {
      ...devDefault,
      brandSubtitle: "",
      headerLinks: [{ label: "Docs", url: "/zh-CN" }],
    },
    "developer-portal",
  );
  const normalizedB = normalizeSiteAppearance(
    {
      ...devDefault,
      brandSubtitle: null,
      headerLinks: [{ label: "Docs", url: "/zh-CN" }],
    },
    "developer-portal",
  );
  assert.equal(
    appearanceEqual(normalizedA, normalizedB, "developer-portal"),
    true,
  );

  const invalid = validateSiteThemeDraft(
    { ...emptyOverrides(), brandPrimary: "not-a-hex" },
    {
      ...devDefault,
      brandSubtitle: "x".repeat(61),
      announcement: { enabled: true, text: "", linkUrl: "javascript:void(0)" },
      headerLinks: Array.from({ length: 6 }, (_, i) => ({
        label: `L${i}`,
        url: "/",
      })),
      footer: {
        copyright: "ok",
        columns: [
          { title: "C1", links: [] },
          { title: "C2", links: [] },
          { title: "C3", links: [] },
        ],
      },
    },
  );
  assert.equal(invalid.valid, false);
  assert.ok(invalid.fieldErrors["overrides.brandPrimary"]);
  assert.ok(invalid.fieldErrors.brandSubtitle);
  assert.ok(invalid.fieldErrors["announcement.text"]);
  assert.ok(invalid.fieldErrors["announcement.linkUrl"]);
  assert.ok(invalid.fieldErrors.headerLinks);
  assert.ok(invalid.fieldErrors["footer.columns"]);

  // The footer is opt-in: `appearance.footer = null` survives normalization and
  // is what the reader uses to render no footer at all.
  const noFooter = normalizeSiteAppearance(
    { ...devDefault, footer: null },
    "developer-portal",
  );
  assert.equal(noFooter.footer, null);
  // Content without an explicit footer object is also "no footer": nothing is
  // invented from the rest of the appearance.
  const implicitNoFooter = normalizeSiteAppearance(
    { ...devDefault },
    "developer-portal",
  );
  assert.equal(implicitNoFooter.footer, null);
  // Enabling it with either field keeps the object, even when one side is empty.
  const linksOnly = normalizeSiteAppearance(
    {
      ...devDefault,
      footer: {
        copyright: null,
        columns: [
          { title: "法务", links: [{ label: "隐私", url: "/privacy" }] },
        ],
      },
    },
    "developer-portal",
  );
  assert.equal(linksOnly.footer?.copyright, null);
  assert.equal(linksOnly.footer?.columns?.length, 1);

  const savePayload = appearanceForSave(
    {
      ...devDefault,
      brandSubtitle: "  开放文档  ",
      announcement: {
        enabled: true,
        text: "  新版本发布  ",
        linkLabel: "",
        linkUrl: "/zh-CN/changelog",
      },
    },
    "developer-portal",
  );
  assert.equal(savePayload.announcement?.text, "新版本发布");
  assert.equal(savePayload.announcement?.linkLabel, null);

  const diffs = appearanceDiffItems(
    { ...devDefault, colorMode: "dark", logoAssetId: "asset-logo" },
    devDefault,
    "developer-portal",
  );
  assert.deepEqual(
    diffs.map((d) => d.key),
    ["colorMode", "logoAssetId"],
  );
});

test("P3-T042: HttpSiteService.replaceTheme sends 0.81.0 presetKey + overrides + appearance with If-Match", async () => {
  const before = globalThis.fetch;
  const calls: {
    url: string;
    method: string;
    headers: Headers;
    body: unknown;
  }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({
      url: String(input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(
      JSON.stringify({
        siteId: "site-1",
        projectId: "proj-1",
        presetKey: "developer-portal",
        overrides: emptyOverrides(),
        appearance: defaultSiteAppearance("developer-portal"),
      }),
      { status: 200, headers: { ETag: '"theme-v2"' } },
    );
  };
  try {
    const client = new HttpSiteService("/api/v1");
    const appearance = defaultSiteAppearance("developer-portal");
    const res = await client.replaceTheme(
      "site-1",
      {
        presetKey: "developer-portal",
        overrides: emptyOverrides(),
        appearance,
      },
      '"theme-v1"',
    );
    assert.equal(res.etag, '"theme-v2"');
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].url, "/api/v1/sites/site-1/theme");
    assert.equal(calls[0].headers.get("If-Match"), '"theme-v1"');
    assert.deepEqual(calls[0].body, {
      presetKey: "developer-portal",
      overrides: emptyOverrides(),
      appearance,
    });

    // Legacy overrides-only invocation stays wrapped cleanly.
    await client.replaceTheme("site-1", emptyOverrides(), '"theme-v2"');
    assert.deepEqual(calls[1].body, { overrides: emptyOverrides() });
  } finally {
    globalThis.fetch = before;
  }
});

test("P3-T042: describeSiteThemeProblem maps 403/409/412 and 422 appearance pointers", () => {
  assert.match(
    describeSiteThemeProblem(Object.assign(new Error("x"), { status: 403 })),
    /无权/,
  );
  assert.match(
    describeSiteThemeProblem(Object.assign(new Error("x"), { status: 409 })),
    /归档/,
  );
  assert.match(
    describeSiteThemeProblem(Object.assign(new Error("x"), { status: 412 })),
    /本地模板、外观与配色输入已保留/,
  );
  assert.match(
    describeSiteThemeProblem(
      Object.assign(new Error("x"), {
        status: 422,
        issues: [{ pointer: "/appearance/logoAssetId", code: "invalid" }],
      }),
    ),
    /浅色 Logo/,
  );
  assert.match(
    describeSiteThemeProblem(
      Object.assign(new Error("x"), {
        status: 422,
        issues: [{ pointer: "/appearance/headerLinks/0/url", code: "invalid" }],
      }),
    ),
    /顶栏外链/,
  );
});

test("P3-T042: PreviewReader collapsible nav tree resolves folder/parent-doc ancestors & code highlighting", () => {
  const docs: PreviewDocument[] = [
    {
      documentId: "doc-parent",
      title: "父文档",
      audience: "Public",
      route: "/zh-CN/parent",
      revision: 1,
      locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
      bindings: { assets: [], snippets: [], documents: [] },
    },
    {
      documentId: "doc-child",
      title: "子文档",
      audience: "Public",
      route: "/zh-CN/parent/child",
      revision: 1,
      locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
      bindings: { assets: [], snippets: [], documents: [] },
    },
  ];
  const nav: PreviewNavigation[] = [
    {
      kind: "group",
      label: "核心分组",
      children: [
        {
          kind: "page",
          label: "父文档",
          target: { kind: "document", documentId: "doc-parent" },
          children: [
            {
              kind: "page",
              label: "子文档",
              target: { kind: "document", documentId: "doc-child" },
            },
          ],
        },
      ],
    },
  ];
  const tree = buildPreviewNavTree(nav, docs, "zh-CN");
  assert.equal(tree.length, 1);
  assert.equal(tree[0].kind, "group");
  assert.equal(tree[0].doc, undefined);
  assert.equal(tree[0].children[0].doc?.route, "/zh-CN/parent");
  assert.equal(
    tree[0].children[0].children[0].doc?.route,
    "/zh-CN/parent/child",
  );

  const ancestors = collectPreviewAncestorKeys(tree, "/zh-CN/parent/child");
  assert.deepEqual(ancestors, ["preview-nav-0-0", "preview-nav-0"]);

  const highlighted = renderKdocHtml([
    {
      type: "codeBlock",
      id: "code-1",
      attrs: { language: "ts" },
      content: [{ type: "text", text: "const x = 42;" }],
    },
  ]);
  assert.match(highlighted, /tok-kw/);
  assert.match(highlighted, /tok-num/);
});

test("P3-T042: admin UI invariants for Theme & Templates tab, Settings cleanup and PreviewReader", () => {
  const mgmt = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(mgmt, /id:\s*"theme",\s*label:\s*"主题与模板"/);
  assert.doesNotMatch(mgmt, /id="site-theme-preset"/);
  // 用户直报 2026-11-25：设置页只保留草稿表单，模板/访问模式的只读卡片和跳转链接
  // 已由「主题与模板」「访问与鉴权」页签承接，不再在设置页重复展示。
  assert.doesNotMatch(mgmt, /data-testid="settings-readonly-template"/);
  assert.doesNotMatch(mgmt, /前往「主题与模板」调整/);
  assert.doesNotMatch(mgmt, /前往「访问与鉴权」修改/);
  // 负责人在新建站点与站点设置两处均为项目成员下拉框，不再是手填 User ID 输入框。
  assert.match(mgmt, /listProjectMembers/);
  assert.doesNotMatch(mgmt, /负责人 User ID/);
  assert.match(
    mgmt,
    /onSiteUpdated=\{\(updated\) => syncSiteUpdate\(updated\)\}/,
  );

  const themeTab = readAdminSrc("components/sites/SiteThemeTab.tsx");
  assert.match(themeTab, /保留当前自定义配色/);
  assert.match(themeTab, /重置为新模板默认色板/);
  assert.match(themeTab, /allowIco=\{pickerSlot === "faviconAssetId"\}/);
  assert.match(themeTab, /draftPresetKey === "developer-portal"/);
  assert.match(themeTab, /ConfirmAction/);
  assert.match(themeTab, /fieldset disabled=\{!canEdit \|\| busy\}/);

  const previewReader = readAdminSrc("components/sites/PreviewReader.tsx");
  assert.match(previewReader, /展开或折叠/);
  assert.match(previewReader, /aria-expanded=\{isExpanded\}/);
  assert.match(previewReader, /aria-controls=\{childrenId\}/);
  assert.match(previewReader, /collectPreviewAncestorKeys/);
  assert.match(
    previewReader,
    /pin\?\.altText !== undefined \? pin\.altText : asset\.defaultAltText/,
  );

  const assetPicker = readAdminSrc("components/assets/AssetPickerModal.tsx");
  assert.match(
    assetPicker,
    /const showAltText = !hideAltText && mode === "image";/,
  );
});
