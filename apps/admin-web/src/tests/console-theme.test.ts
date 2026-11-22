import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONSOLE_THEMES,
  CONSOLE_THEME_ORDER,
  CONSOLE_THEME_STORAGE_KEY,
  DEFAULT_CONSOLE_THEME,
  applyConsoleTheme,
  isConsoleThemeId,
  isConsoleThemePreference,
  loadConsoleThemePreference,
  resolveConsoleTheme,
  saveConsoleThemePreference,
  type ConsoleThemeTokens,
} from "@docfabric/ui/theme";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("consoleThemes: default theme preserves pine baseline and complete RGB channels", () => {
  assert.equal(DEFAULT_CONSOLE_THEME, "pine");
  assert.deepEqual(CONSOLE_THEME_ORDER, ["pine", "slate", "warm", "midnight"]);
  assert.equal(CONSOLE_THEMES.pine.tokens.accentChannels, "26 94 72");
  assert.equal(CONSOLE_THEMES.pine.appearance, "light");
  assert.equal(CONSOLE_THEMES.midnight.appearance, "dark");

  const tokenKeys: Array<keyof ConsoleThemeTokens> = [
    "surfaceChannels",
    "canvasChannels",
    "sidebarChannels",
    "hoverChannels",
    "lineChannels",
    "controlLineChannels",
    "inkChannels",
    "secondaryChannels",
    "mutedChannels",
    "accentChannels",
    "accentStrongChannels",
    "onAccentChannels",
    "selectedChannels",
    "selectionLineChannels",
  ];

  for (const id of CONSOLE_THEME_ORDER) {
    const theme = CONSOLE_THEMES[id];
    assert.equal(theme.id, id);
    for (const key of tokenKeys) {
      assert.match(
        theme.tokens[key],
        /^\d{1,3} \d{1,3} \d{1,3}$/,
        `${id}.${key} must be space-separated RGB channels`,
      );
    }
  }
});

test("consoleThemes: preference guards and system resolution", () => {
  assert.equal(isConsoleThemeId("pine"), true);
  assert.equal(isConsoleThemeId("midnight"), true);
  assert.equal(isConsoleThemeId("system"), false);
  assert.equal(isConsoleThemeId("unknown"), false);

  assert.equal(isConsoleThemePreference("system"), true);
  assert.equal(isConsoleThemePreference("warm"), true);
  assert.equal(isConsoleThemePreference(null), false);

  assert.equal(resolveConsoleTheme("system", false).id, "pine");
  assert.equal(resolveConsoleTheme("system", true).id, "midnight");
  assert.equal(resolveConsoleTheme("slate", true).id, "slate");
});

test("consoleThemes: storage helpers fall back cleanly and persist preference", () => {
  assert.equal(loadConsoleThemePreference(), DEFAULT_CONSOLE_THEME);

  const backing = new Map<string, string>();
  const originalWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => backing.get(key) ?? null,
        setItem: (key: string, value: string) => {
          backing.set(key, value);
        },
      },
    };

    saveConsoleThemePreference("warm");
    assert.equal(backing.get(CONSOLE_THEME_STORAGE_KEY), "warm");
    assert.equal(loadConsoleThemePreference(), "warm");

    backing.set(CONSOLE_THEME_STORAGE_KEY, "invalid-theme");
    assert.equal(loadConsoleThemePreference(), DEFAULT_CONSOLE_THEME);
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
});

test("consoleThemes: applyConsoleTheme writes attributes and CSS custom properties", () => {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const target = {
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value);
    },
    style: {
      colorScheme: "",
      setProperty: (name: string, value: string) => {
        props.set(name, value);
      },
    },
  } as unknown as HTMLElement;

  applyConsoleTheme(CONSOLE_THEMES.midnight, target);

  assert.equal(attrs.get("data-console-theme"), "midnight");
  assert.equal(attrs.get("data-console-appearance"), "dark");
  assert.equal(target.style.colorScheme, "dark");
  assert.equal(
    props.get("--console-canvas-channels"),
    CONSOLE_THEMES.midnight.tokens.canvasChannels,
  );
  assert.equal(
    props.get("--console-accent-channels"),
    CONSOLE_THEMES.midnight.tokens.accentChannels,
  );
  assert.equal(
    props.get("--console-surface-channels"),
    CONSOLE_THEMES.midnight.tokens.surfaceChannels,
  );
});

test("project management views share unified console layout contract and have no indigo leaks", () => {
  const projectMenuFiles = [
    "../components/documents/DocumentManagementView.tsx",
    "../components/faqs/FaqManagementView.tsx",
    "../components/api/ApiDefinitionManagementView.tsx",
    "../components/snippets/SnippetManagementView.tsx",
    "../components/spaces/SpaceListView.tsx",
    "../components/spaces/SpaceWorkspaceView.tsx",
    "../components/sites/SiteManagementView.tsx",
    "../components/versions/VersionManagementView.tsx",
    "../components/members/MembersPermissionsView.tsx",
    "../components/settings/ProjectSettingsView.tsx",
    "../components/search/ProjectSearchView.tsx",
  ];

  const pageHeaderSrc = fs.readFileSync(
    path.resolve(__dirname, "../components/patterns/PageHeader.tsx"),
    "utf8",
  );
  assert.match(pageHeaderSrc, /console-page console-management/);
  assert.match(pageHeaderSrc, /console-container/);

  for (const relPath of projectMenuFiles) {
    const absPath = path.resolve(__dirname, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const usesPatternShell =
      /\b(?:ListPage|SettingsPage|DetailPage|PageShell)\b/.test(source);
    if (!usesPatternShell) {
      assert.match(
        source,
        /console-management|console-page/,
        `${relPath} must use console-management / console-page scope`,
      );
      assert.match(
        source,
        /console-container/,
        `${relPath} must use console-container width & padding alignment`,
      );
    }
    assert.doesNotMatch(
      source,
      /\bindigo-\d+/,
      `${relPath} must not contain hardcoded indigo-* classes`,
    );
  }
});

test("normal console views do not render persistent relogin buttons", () => {
  const checkedViews = [
    "../components/documents/DocumentManagementView.tsx",
    "../components/versions/VersionManagementView.tsx",
    "../components/sites/SiteManagementView.tsx",
    "../components/spaces/SpacePermissionsTab.tsx",
  ];

  for (const relPath of checkedViews) {
    const absPath = path.resolve(__dirname, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    assert.doesNotMatch(
      source,
      /<button[\s\S]{0,300}?重新登录[\s\S]{0,60}?<\/button>/,
      `${relPath} must not include standalone header/banner 重新登录 buttons`,
    );
  }
});

test("space and site secondary pages share unified detail header, tabs, settings width, and 288px right panels", () => {
  const spaceWorkspace = fs.readFileSync(
    path.resolve(__dirname, "../components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );
  const siteMgmt = fs.readFileSync(
    path.resolve(__dirname, "../components/sites/SiteManagementView.tsx"),
    "utf8",
  );
  // P2-T063 / P2-T066 / P2-T078: SiteManagementView and SpaceWorkspaceView consume shared
  // DetailHeader + DetailTabs directly instead of the retired ConsoleDetail* shims.
  for (const [label, source, headerPattern, tabsPattern] of [
    [
      "SpaceWorkspaceView.tsx",
      spaceWorkspace,
      /\bDetailHeader\b/,
      /\bDetailTabs\b/,
    ],
    ["SiteManagementView.tsx", siteMgmt, /\bDetailPage\b/, /\bDetailPage\b/],
  ] as const) {
    assert.match(
      source,
      headerPattern,
      `${label} must use the shared detail header composition`,
    );
    assert.match(
      source,
      tabsPattern,
      `${label} must use the shared detail tabs composition`,
    );
  }

  for (const relPath of [
    "../components/settings/ProjectSettingsView.tsx",
    "../components/spaces/SpaceSettingsTab.tsx",
  ]) {
    const source = fs.readFileSync(path.resolve(__dirname, relPath), "utf8");
    assert.doesNotMatch(
      source,
      /\bmax-w-4xl\b/,
      `${relPath} must fill the shared console-container width rather than max-w-4xl`,
    );
  }

  const assetView = fs.readFileSync(
    path.resolve(__dirname, "../components/assets/AssetManagementView.tsx"),
    "utf8",
  );
  const spaceList = fs.readFileSync(
    path.resolve(__dirname, "../components/spaces/SpaceListView.tsx"),
    "utf8",
  );
  const spaceTreePanel = fs.readFileSync(
    path.resolve(__dirname, "../components/spaces/SpaceTreePanel.tsx"),
    "utf8",
  );
  const snippetView = fs.readFileSync(
    path.resolve(__dirname, "../components/snippets/SnippetManagementView.tsx"),
    "utf8",
  );

  assert.match(assetView, /\bconsole-inspector\b/);
  assert.doesNotMatch(assetView, /\bw-\[340px\]/);
  assert.match(spaceList, /\bconsole-inspector\b/);
  assert.doesNotMatch(spaceList, /\bw-80\b/);
  assert.match(spaceTreePanel, /\blg:w-72\b/);
  assert.doesNotMatch(spaceTreePanel, /\blg:w-80\b/);
  assert.match(snippetView, /\bconsole-inspector\b/);
  assert.doesNotMatch(snippetView, /\bw-\[330px\]/);
  assert.doesNotMatch(siteMgmt, /xl:grid-cols-\[2fr_1fr\]/);
});

test("TopBar removes dead notification/help buttons and duplicate theme switcher; UserMenu supports click-outside and Escape close", () => {
  const topBar = fs.readFileSync(
    path.resolve(__dirname, "../components/layout/TopBar.tsx"),
    "utf8",
  );
  const userMenu = fs.readFileSync(
    path.resolve(__dirname, "../components/layout/UserMenu.tsx"),
    "utf8",
  );
  const membersPerms = fs.readFileSync(
    path.resolve(__dirname, "../components/members/MembersPermissionsView.tsx"),
    "utf8",
  );

  assert.doesNotMatch(topBar, /ThemeSwitcherButton/);
  assert.doesNotMatch(topBar, /通知中心|帮助文档/);
  assert.match(userMenu, /ThemeOptionList/);
  assert.match(userMenu, /Popover/);
  assert.match(userMenu, /PopoverContent/);
  assert.match(userMenu, /DialogContent/);
  assert.match(userMenu, /triggerRef\.current\?\.focus/);
  assert.match(userMenu, /onBeforeLogout/);
  assert.match(
    membersPerms,
    /grid-cols-1 md:grid-cols-2 gap-4 items-start/,
    "grant target and direct role should sit in a symmetric 2-column row",
  );
  assert.doesNotMatch(membersPerms, /GET \?action=/);
  assert.doesNotMatch(membersPerms, /OpenAPI 0\.11\.0/);
  assert.doesNotMatch(membersPerms, /explainEffectivePermissions/);
  assert.doesNotMatch(membersPerms, /显式动作检查/);
  assert.doesNotMatch(membersPerms, /<datalist\b/);
  assert.match(membersPerms, /<SelectTrigger[\s\S]{0,120}id="perm-grant-user"/);
  assert.match(membersPerms, /<SelectTrigger[\s\S]{0,120}id="perm-grant-team"/);

  const analyticsView = fs.readFileSync(
    path.resolve(
      __dirname,
      "../components/analytics/AnalyticsDashboardView.tsx",
    ),
    "utf8",
  );
  assert.doesNotMatch(analyticsView, /<select\b/);
  assert.match(
    analyticsView,
    /<FormField[\s\S]{0,100}id="analytics-site-select"[\s\S]{0,240}<SelectControl/,
  );
});
