import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
  DEFAULT_SPACE_TREE_WIDTH,
  LAYOUT_PREFERENCES_STORAGE_KEY,
  MAX_SPACE_TREE_WIDTH,
  MIN_SPACE_TREE_WIDTH,
  clampSpaceTreeWidth,
  isEditableKeyboardTarget,
  isSidebarCollapseShortcut,
  loadLayoutPreferences,
  parseLayoutPreferences,
  resolveEffectiveSidebarCollapsed,
  saveLayoutPreferences,
} from "../components/layout/layoutPreferenceModel.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(srcRoot, relPath), "utf8");
}

function withMockWindowStorage(
  localStorageImpl: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  },
  fn: () => void,
) {
  const originalWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      localStorage: localStorageImpl,
    };
    fn();
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
}

test("layoutPreferences: defaults, width clamping, parsing, and persistence under docfabric.admin.layout.v1", () => {
  assert.equal(LAYOUT_PREFERENCES_STORAGE_KEY, "docfabric.admin.layout.v1");
  assert.equal(DEFAULT_SPACE_TREE_WIDTH, 256);
  assert.equal(MIN_SPACE_TREE_WIDTH, 200);
  assert.equal(MAX_SPACE_TREE_WIDTH, 380);

  assert.equal(clampSpaceTreeWidth(120), 200);
  assert.equal(clampSpaceTreeWidth(200), 200);
  assert.equal(clampSpaceTreeWidth(299.6), 300);
  assert.equal(clampSpaceTreeWidth(500), 380);
  assert.equal(clampSpaceTreeWidth(Number.NaN), 256);
  assert.equal(clampSpaceTreeWidth(Number.POSITIVE_INFINITY), 256);

  assert.deepEqual(
    parseLayoutPreferences(null),
    DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
  );
  assert.deepEqual(
    parseLayoutPreferences("{not-json"),
    DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
  );
  assert.deepEqual(
    parseLayoutPreferences(
      JSON.stringify({
        sidebarCollapsed: true,
        autoCollapseSidebarInWorkspace: false,
        spaceTreeCollapsed: true,
        spaceTreeWidth: 999,
        editorWidthMode: "invalid-mode",
        assetFolderCollapsed: "yes",
        zenMode: true,
        workspaceSidebarOverride: "expanded",
      }),
    ),
    {
      sidebarCollapsed: true,
      autoCollapseSidebarInWorkspace: false,
      spaceTreeCollapsed: true,
      spaceTreeWidth: 380,
      editorWidthMode: "standard",
      assetFolderCollapsed: false,
    },
  );

  const backing = new Map<string, string>();
  withMockWindowStorage(
    {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
    },
    () => {
      assert.deepEqual(
        loadLayoutPreferences(),
        DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
      );

      saveLayoutPreferences({
        sidebarCollapsed: true,
        autoCollapseSidebarInWorkspace: true,
        spaceTreeCollapsed: true,
        spaceTreeWidth: 312,
        editorWidthMode: "wide",
        assetFolderCollapsed: true,
      });

      const stored = backing.get(LAYOUT_PREFERENCES_STORAGE_KEY);
      assert.ok(stored, "must write under docfabric.admin.layout.v1");
      assert.deepEqual(loadLayoutPreferences(), {
        sidebarCollapsed: true,
        autoCollapseSidebarInWorkspace: true,
        spaceTreeCollapsed: true,
        spaceTreeWidth: 312,
        editorWidthMode: "wide",
        assetFolderCollapsed: true,
      });
    },
  );
});

test("layoutPreferences: degrades safely when localStorage throws in private mode", () => {
  withMockWindowStorage(
    {
      getItem: () => {
        throw new Error("SecurityError: storage disabled");
      },
      setItem: () => {
        throw new Error("QuotaExceededError: storage disabled");
      },
    },
    () => {
      assert.deepEqual(
        loadLayoutPreferences(),
        DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
      );
      assert.doesNotThrow(() =>
        saveLayoutPreferences({
          ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
          sidebarCollapsed: true,
        }),
      );
    },
  );
});

test("layoutPreferences: resolves space workspace auto-collapse, session override, and restore on exit", () => {
  // Outside workspace: follows global sidebarCollapsed
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: false,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: false,
      workspaceSidebarOverride: null,
    }),
    false,
  );
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: true,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: false,
      workspaceSidebarOverride: null,
    }),
    true,
  );

  // Entering space workspace with autoCollapse=true: collapses automatically
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: false,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: true,
      workspaceSidebarOverride: null,
    }),
    true,
  );

  // User manually expands inside space workspace: session override wins
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: false,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: true,
      workspaceSidebarOverride: "expanded",
    }),
    false,
  );

  // When autoCollapse=false and global=false, manual collapse override works inside workspace
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: false,
      autoCollapseSidebarInWorkspace: false,
      inSpaceWorkspace: true,
      workspaceSidebarOverride: "collapsed",
    }),
    true,
  );

  // Leaving space workspace resets override (false branch ignores stale override) and restores global preference
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: false,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: false,
      workspaceSidebarOverride: "expanded",
    }),
    false,
  );
  assert.equal(
    resolveEffectiveSidebarCollapsed({
      sidebarCollapsed: true,
      autoCollapseSidebarInWorkspace: true,
      inSpaceWorkspace: false,
      workspaceSidebarOverride: "expanded",
    }),
    true,
  );
});

test("layoutPreferences: Cmd/Ctrl+\\ shortcut matches non-editable targets and ignores inputs/contenteditable", () => {
  assert.equal(
    isEditableKeyboardTarget({ tagName: "INPUT" } as unknown as EventTarget),
    true,
  );
  assert.equal(
    isEditableKeyboardTarget({ tagName: "TEXTAREA" } as unknown as EventTarget),
    true,
  );
  assert.equal(
    isEditableKeyboardTarget({ tagName: "SELECT" } as unknown as EventTarget),
    true,
  );
  assert.equal(
    isEditableKeyboardTarget({
      tagName: "DIV",
      isContentEditable: true,
    } as unknown as EventTarget),
    true,
  );
  assert.equal(
    isEditableKeyboardTarget({
      tagName: "P",
      closest: (selector: string) =>
        selector.includes("contenteditable") ? {} : null,
    } as unknown as EventTarget),
    true,
  );
  assert.equal(
    isEditableKeyboardTarget({
      tagName: "BUTTON",
      isContentEditable: false,
      getAttribute: () => null,
      closest: () => null,
    } as unknown as EventTarget),
    false,
  );

  assert.equal(
    isSidebarCollapseShortcut({
      key: "\\",
      code: "Backslash",
      metaKey: true,
      ctrlKey: false,
      target: { tagName: "BODY" } as unknown as EventTarget,
    }),
    true,
  );
  assert.equal(
    isSidebarCollapseShortcut({
      key: "\\",
      code: "Backslash",
      metaKey: false,
      ctrlKey: true,
      target: null,
    }),
    true,
  );
  assert.equal(
    isSidebarCollapseShortcut({
      key: "\\",
      code: "Backslash",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      target: null,
    }),
    false,
  );
  assert.equal(
    isSidebarCollapseShortcut({
      key: "\\",
      code: "Backslash",
      metaKey: true,
      ctrlKey: false,
      target: { tagName: "INPUT" } as unknown as EventTarget,
    }),
    false,
  );
  assert.equal(
    isSidebarCollapseShortcut({
      key: "\\",
      code: "Backslash",
      metaKey: false,
      ctrlKey: true,
      target: {
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as EventTarget,
    }),
    false,
  );
});

test("Icon Rail & Shell integration: ProjectSidebar, OrgSidebar, ProjectAppShell, and App uphold layout & safety invariants", () => {
  const projectSidebarSrc = readSrc("components/layout/ProjectSidebar.tsx");
  assert.match(projectSidebarSrc, /collapsed\s*=\s*false/);
  assert.match(projectSidebarSrc, /w-14/);
  assert.match(projectSidebarSrc, /w-60/);
  assert.match(projectSidebarSrc, /transition-\[width\] duration-150/);
  assert.match(projectSidebarSrc, /data-testid="sidebar-collapse-toggle"/);
  assert.match(projectSidebarSrc, /panel_left_close/);
  assert.match(projectSidebarSrc, /panel_left_open/);
  assert.match(projectSidebarSrc, /<TooltipContent side="right"/);
  assert.match(
    projectSidebarSrc,
    /<Separator className="mx-auto my-2 w-6" \/>/,
  );
  assert.match(projectSidebarSrc, /side=\{collapsed \? "right" : "bottom"\}/);
  assert.match(projectSidebarSrc, /renderNavItem\(spacesItem\)/);
  assert.ok(!projectSidebarSrc.includes("OrgSwitcherPopover"));

  const orgSidebarSrc = readSrc("components/layout/OrgSidebar.tsx");
  assert.match(orgSidebarSrc, /collapsed\s*=\s*false/);
  assert.match(orgSidebarSrc, /w-14/);
  assert.match(orgSidebarSrc, /w-64/);
  assert.match(orgSidebarSrc, /transition-\[width\] duration-150/);
  assert.match(orgSidebarSrc, /data-testid="sidebar-collapse-toggle"/);
  assert.match(orgSidebarSrc, /panel_left_close/);
  assert.match(orgSidebarSrc, /panel_left_open/);
  assert.match(orgSidebarSrc, /<TooltipContent side="right"/);
  assert.match(orgSidebarSrc, /<Separator className="mx-auto my-2 w-6" \/>/);
  assert.match(orgSidebarSrc, /组织管理/);
  assert.match(orgSidebarSrc, /OrgSwitcherPopover/);

  const shellSrc = readSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shellSrc, /activeRoute === "spaces"/);
  assert.match(shellSrc, /Boolean\(activeSpaceId\)/);
  assert.match(shellSrc, /activeSpaceTab === "workspace"/);
  assert.match(shellSrc, /setInSpaceWorkspace/);
  assert.match(shellSrc, /collapsed=\{desktopSidebarCollapsed\}/);
  assert.match(shellSrc, /onToggleCollapse=\{layoutPrefs\?\.toggleSidebar\}/);
  assert.match(
    shellSrc,
    /<NavigationDrawer[\s\S]*?<ProjectSidebar[\s\S]*?collapsed=\{false\}/,
  );

  const appSrc = readSrc("AppRoot.tsx");
  const consoleSrc = readSrc("ConsoleRoot.tsx");
  assert.match(consoleSrc, /<LayoutPreferenceProvider>/);
  assert.match(appSrc, /collapsed=\{effectiveSidebarCollapsed\}/);
  assert.match(appSrc, /onToggleCollapse=\{toggleSidebar\}/);
  assert.match(
    appSrc,
    /<NavigationDrawer[\s\S]*?<OrgSidebar[\s\S]*?collapsed=\{false\}/,
  );

  const prefsSrc = readSrc("components/layout/layoutPreferences.tsx");
  assert.match(prefsSrc, /workspaceSidebarOverride/);
  assert.match(
    prefsSrc,
    /if \(!active\) \{\s*setWorkspaceSidebarOverride\(null\);\s*\}/,
  );
  assert.match(prefsSrc, /isSidebarCollapseShortcut/);
});
