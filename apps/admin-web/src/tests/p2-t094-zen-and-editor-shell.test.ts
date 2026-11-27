import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
  EDITOR_WIDTH_OPTIONS,
  LAYOUT_PREFERENCES_STORAGE_KEY,
  ZEN_ESCAPE_OVERLAY_SELECTOR,
  getEditorPageWidthClass,
  getEditorWidthOption,
  isZenModeShortcut,
  loadLayoutPreferences,
  parseLayoutPreferences,
  saveLayoutPreferences,
  shouldExitZenOnEscape,
  type EditorWidthMode,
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

test("editor width model: maps standard/wide/full to exact column classes and persists across reloads", () => {
  assert.deepEqual(
    EDITOR_WIDTH_OPTIONS.map((o) => [o.mode, o.maxWidthClass]),
    [
      ["standard", "max-w-[924px]"],
      ["wide", "max-w-[1184px]"],
      ["full", "max-w-none"],
    ],
  );
  assert.equal(getEditorPageWidthClass("standard"), "max-w-[924px]");
  assert.equal(getEditorPageWidthClass("wide"), "max-w-[1184px]");
  assert.equal(getEditorPageWidthClass("full"), "max-w-none");
  assert.equal(
    getEditorWidthOption("invalid" as EditorWidthMode).mode,
    "standard",
  );

  const backing = new Map<string, string>();
  withMockWindowStorage(
    {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => backing.set(k, v),
    },
    () => {
      for (const mode of ["standard", "wide", "full"] as const) {
        saveLayoutPreferences({
          ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES,
          editorWidthMode: mode,
        });
        assert.equal(loadLayoutPreferences().editorWidthMode, mode);
        assert.ok(backing.get(LAYOUT_PREFERENCES_STORAGE_KEY)?.includes(mode));
      }
    },
  );

  // Transient zenMode is never loaded from persisted storage
  const parsed = parseLayoutPreferences(
    JSON.stringify({ editorWidthMode: "full", zenMode: true }),
  );
  assert.equal(parsed.editorWidthMode, "full");
  assert.equal("zenMode" in parsed, false);
});

test("Zen mode keyboard model: Cmd/Ctrl+Shift+F toggle and overlay-safe Esc exit", () => {
  // Cmd/Ctrl + Shift + F matches inside editor surfaces (even when target is contenteditable/input)
  assert.equal(
    isZenModeShortcut({
      key: "F",
      code: "KeyF",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      target: {
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as EventTarget,
    }),
    true,
  );
  assert.equal(
    isZenModeShortcut({
      key: "f",
      code: "KeyF",
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
      target: null,
    }),
    true,
  );
  // Plain Cmd/Ctrl+F (browser find) or Alt+Shift+F must NOT trigger Zen mode
  assert.equal(
    isZenModeShortcut({
      key: "f",
      code: "KeyF",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      target: null,
    }),
    false,
  );
  assert.equal(
    isZenModeShortcut({
      key: "f",
      code: "KeyF",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: true,
      target: null,
    }),
    false,
  );

  // Esc exits Zen mode only when active and no modal/menu/preview/overlay is blocking
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Escape",
      querySelector: () => null,
    }),
    true,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: false,
      key: "Escape",
      querySelector: () => null,
    }),
    false,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Enter",
      querySelector: () => null,
    }),
    false,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Escape",
      defaultPrevented: true,
      querySelector: () => null,
    }),
    false,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Escape",
      previewMode: true,
      querySelector: () => null,
    }),
    false,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Escape",
      hasOpenOverlay: true,
      querySelector: () => null,
    }),
    false,
  );
  assert.equal(
    shouldExitZenOnEscape({
      zenMode: true,
      key: "Escape",
      querySelector: (selector) => {
        assert.equal(selector, ZEN_ESCAPE_OVERLAY_SELECTOR);
        return { role: "dialog" };
      },
    }),
    false,
  );
  // Overlay TOC blocks Esc exit, whereas docked TOC does not match ZEN_ESCAPE_OVERLAY_SELECTOR
  assert.match(
    ZEN_ESCAPE_OVERLAY_SELECTOR,
    /\.editor-toc\[data-toc-collapsed="false"\]\[data-toc-overlay="true"\]/,
  );
});

test("Shared controls & full-chain Zen Mode wiring: ProjectAppShell, SpaceWorkspaceView, LayoutPreferenceProvider", () => {
  const widthToggleSrc = readSrc("components/editor/EditorWidthToggle.tsx");
  assert.match(widthToggleSrc, /useLayoutPreferencesOptional/);
  assert.match(widthToggleSrc, /EDITOR_WIDTH_OPTIONS/);
  assert.match(widthToggleSrc, /data-testid="editor-width-toggle"/);
  assert.match(widthToggleSrc, /editor-width-option-/);
  assert.match(widthToggleSrc, /dispatchEvent\(new Event\("resize"\)\)/);

  const zenControlsSrc = readSrc("components/editor/EditorZenControls.tsx");
  assert.match(zenControlsSrc, /useLayoutPreferencesOptional/);
  assert.match(zenControlsSrc, /isZenModeShortcut/);
  assert.match(zenControlsSrc, /shouldExitZenOnEscape/);
  assert.match(zenControlsSrc, /data-testid="editor-zen-toggle"/);
  assert.match(zenControlsSrc, /退出专注 \(Esc\)/);
  // Auto-reset on component unmount
  assert.match(
    zenControlsSrc,
    /useEffect\(\(\) => \{\s*return \(\) => \{\s*commitZenRef\.current\(false\);\s*\};\s*\}, \[\]\)/,
  );

  // LayoutPreferenceProvider auto-resets zenMode on hashchange route transitions
  const prefsSrc = readSrc("components/layout/layoutPreferences.tsx");
  assert.match(
    prefsSrc,
    /window\.addEventListener\("hashchange", resetZenOnRouteChange\)/,
  );

  // ProjectAppShell hides TopBar, ProjectSidebar, and NavigationDrawer in Zen mode and resets on route change
  const shellSrc = readSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shellSrc, /data-zen-mode=\{zenMode \? "true" : undefined\}/);
  assert.match(shellSrc, /\{!zenMode && \(\s*<TopBar\b/);
  assert.match(shellSrc, /\{!zenMode && \(\s*<ProjectSidebar\b/);
  assert.match(shellSrc, /\{!zenMode && \(\s*<NavigationDrawer\b/);
  assert.match(
    shellSrc,
    /setZenMode\?\.\(false\);\s*\}, \[activeRoute, activeSpaceId, activeSpaceTab, projectId, setZenMode\]\)/,
  );

  // SpaceWorkspaceView hides compact header / detail header and desktop SpaceTreePanel in Zen mode
  const workspaceSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  assert.match(workspaceSrc, /\{!zenMode &&\s*\(activeTab === "workspace" \?/);
  assert.match(workspaceSrc, /\{!zenMode && !treeCollapsed && \(/);
  assert.match(
    workspaceSrc,
    /if \(activeTab !== "workspace" \|\| !selectedDocumentId\) \{\s*setZenMode\?\.\(false\);\s*\}/,
  );
});

test("Three editors (DocumentEditor, FaqEditorView, SnippetEditorView) align width modes, Zen controls, actionbar, and container-adaptive properties", () => {
  const docSrc = readSrc("components/editor/DocumentEditor.tsx");
  const faqSrc = readSrc("components/faqs/FaqEditorView.tsx");
  const snippetSrc = readSrc("components/snippets/SnippetEditorView.tsx");
  const cssSrc = readSrc("index.css");

  // None of the three editors should retain hardcoded max-w-3xl or fixed max-w-[924px] on .editor-page
  assert.doesNotMatch(docSrc, /editor-page[^"]*max-w-\[924px\]/);
  assert.doesNotMatch(faqSrc, /editor-page[^"]*max-w-3xl/);
  assert.doesNotMatch(snippetSrc, /editor-page[^"]*max-w-3xl/);

  // All three editors share EditorWidthToggle, EditorZenControls, getEditorPageWidthClass, and container-adaptive useEditorProperties
  for (const [name, src] of [
    ["DocumentEditor", docSrc],
    ["FaqEditorView", faqSrc],
    ["SnippetEditorView", snippetSrc],
  ] as const) {
    assert.match(
      src,
      /<EditorWidthToggle\b/,
      `${name} must mount EditorWidthToggle`,
    );
    assert.match(
      src,
      /<EditorZenControls\b/,
      `${name} must mount EditorZenControls`,
    );
    assert.match(
      src,
      /data-width=\{editorWidthMode\}/,
      `${name} must set data-width on .editor-page`,
    );
    assert.match(
      src,
      /getEditorPageWidthClass\(editorWidthMode\)/,
      `${name} must apply getEditorPageWidthClass`,
    );
    assert.match(
      src,
      /const workspaceRef = useRef<HTMLDivElement>\(null\);/,
      `${name} must define workspaceRef`,
    );
    assert.match(
      src,
      /useEditorProperties\(!(?:focus|zenMode),\s*false,\s*workspaceRef\)/,
      `${name} must wire !zenMode and workspaceRef to useEditorProperties`,
    );
    assert.match(
      src,
      /<div\s+ref=\{workspaceRef\}\s+className="editor-workspace[^"]*"\s+data-zen-mode=/,
      `${name} must attach workspaceRef and data-zen-mode on .editor-workspace`,
    );
    assert.match(
      src,
      /aria-label="撤销"[\s\S]*?aria-label="重做"/,
      `${name} must provide undo/redo controls in editor-actionbar`,
    );
  }

  // DocumentEditor hides leftToolbarSlot & right-side management buttons in Zen mode and exposes zen-save-status
  assert.match(docSrc, /\{!focus && leftToolbarSlot && \(/);
  assert.match(docSrc, /data-testid="zen-save-status"/);

  // FaqEditorView & SnippetEditorView keep save status visible in Zen mode and hide management buttons + EditorPropertiesToggle
  assert.match(faqSrc, /data-testid="faq-save-status"[\s\S]*?\{!zenMode && \(/);
  assert.match(
    snippetSrc,
    /data-testid="snippet-save-status"[\s\S]*?\{!zenMode && \(/,
  );

  // Domain restrictions remain intact for FAQ and Snippet
  assert.match(faqSrc, /FAQ_ANSWER_RESTRICTION/);
  assert.match(snippetSrc, /SNIPPET_INSERT_KINDS/);

  // CSS rules enforce 40px actionbar and three-width column sizing across all three editors
  assert.match(cssSrc, /\.editor-actionbar\s*\{[\s\S]*?min-h-10/);
  assert.match(
    cssSrc,
    /\.editor-workspace \.editor-canvas \.editor-page\[data-width="standard"\]\s*\{\s*max-width:\s*924px;/,
  );
  assert.match(
    cssSrc,
    /\.editor-workspace \.editor-canvas \.editor-page\[data-width="wide"\]\s*\{\s*max-width:\s*1184px;/,
  );
  assert.match(
    cssSrc,
    /\.editor-workspace \.editor-canvas \.editor-page\[data-width="full"\]\s*\{\s*max-width:\s*none;/,
  );
});
