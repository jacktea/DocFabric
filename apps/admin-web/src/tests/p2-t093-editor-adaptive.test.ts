import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTAINER_FALLBACK_MEDIA_QUERY,
  INLINE_INSPECTOR_MIN_WIDTH,
  isCompactContainerWidth,
  matchesFallbackMediaQuery,
  measureContainerWidth,
} from "../components/layout/useContainerBreakpoint.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

function withMockWindow(
  mockWindow: { matchMedia?: (query: string) => { matches: boolean } },
  fn: () => void,
) {
  const originalWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = mockWindow;
    fn();
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
}

test("useContainerBreakpoint model: 1120px threshold, element measurement, and (max-width: 1535px) fallback", () => {
  assert.equal(INLINE_INSPECTOR_MIN_WIDTH, 1120);
  assert.equal(CONTAINER_FALLBACK_MEDIA_QUERY, "(max-width: 1535px)");

  // Net container width < 1120px enters compact (Sheet drawer) mode; >= 1120px allows inline docking
  assert.equal(isCompactContainerWidth(968), true);
  assert.equal(isCompactContainerWidth(1119), true);
  assert.equal(isCompactContainerWidth(1120), false);
  assert.equal(isCompactContainerWidth(1320), false);
  assert.equal(isCompactContainerWidth(0), false);
  assert.equal(isCompactContainerWidth(Number.NaN), false);

  // Container width measurement prefers positive getBoundingClientRect().width then clientWidth
  assert.equal(measureContainerWidth(null), null);
  assert.equal(
    measureContainerWidth({
      getBoundingClientRect: () => ({ width: 968.4 }),
      clientWidth: 960,
    } as unknown as HTMLElement),
    968.4,
  );
  assert.equal(
    measureContainerWidth({
      getBoundingClientRect: () => ({ width: 0 }),
      clientWidth: 1140,
    } as unknown as HTMLElement),
    1140,
  );
  assert.equal(
    measureContainerWidth({
      getBoundingClientRect: () => ({ width: 0 }),
      clientWidth: 0,
    } as unknown as HTMLElement),
    null,
  );

  // Media query fallback checks (max-width: 1535px)
  withMockWindow(
    {
      matchMedia: (query: string) => ({
        matches: query === "(max-width: 1535px)",
      }),
    },
    () => {
      assert.equal(matchesFallbackMediaQuery(), true);
    },
  );
  withMockWindow(
    {
      matchMedia: () => ({ matches: false }),
    },
    () => {
      assert.equal(matchesFallbackMediaQuery(), false);
    },
  );
});

test("useContainerBreakpoint hook: observes ResizeObserver when ref is present and falls back to (max-width: 1535px) otherwise", () => {
  const hookSrc = readSrc("components/layout/useContainerBreakpoint.ts");
  assert.match(hookSrc, /export const INLINE_INSPECTOR_MIN_WIDTH = 1120/);
  assert.match(hookSrc, /\(max-width: 1535px\)/);
  assert.match(hookSrc, /new ResizeObserver\(/);
  assert.match(hookSrc, /observer\.observe\(target\)/);
  assert.match(hookSrc, /observer\.disconnect\(\)/);
  assert.match(hookSrc, /media\.addEventListener\("change",\s*onChange\)/);
});

test("EditorProperties: switches between Sheet drawer (<1120px) and inline dock (>=1120px) and restores trigger focus on close", () => {
  const propsSrc = readSrc("components/editor/EditorProperties.tsx");
  assert.match(propsSrc, /useContainerBreakpoint\(/);
  assert.match(propsSrc, /INLINE_INSPECTOR_MIN_WIDTH/);
  assert.match(
    propsSrc,
    /export function useEditorProperties\(\s*available = true,\s*defaultOpen = false,\s*containerRef\?: RefObject<HTMLElement \| null>,\s*\)/,
  );
  assert.doesNotMatch(propsSrc, /max-width:\s*1279px/);
  assert.match(propsSrc, /restoreTriggerFocus/);
  assert.match(
    propsSrc,
    /if \(compact\)\s*\{\s*setDrawerOpen\(false\);\s*restoreTriggerFocus\(\);/,
  );
  assert.match(propsSrc, /onCloseAutoFocus=\{/);
  assert.match(propsSrc, /data-testid="editor-properties-toggle"/);
  assert.match(propsSrc, /data-testid="editor-properties-close"/);
  assert.match(propsSrc, /<Sheet[\s\S]*?<SheetContent[\s\S]*?data-drawer=""/);

  const cssSrc = readSrc("index.css");
  assert.match(
    cssSrc,
    /\.editor-properties\[data-drawer\]\s*\{[\s\S]*?z-50/,
    "drawer SheetContent must stack cleanly with SheetOverlay at z-50",
  );
});

test("DocumentEditor: passes workspaceRef to useEditorProperties, compresses header into single meta bar with Locale DropdownMenu, and removes duplicate workspace breadcrumb", () => {
  const docSrc = readSrc("components/editor/DocumentEditor.tsx");
  const headerSrc = readSrc("components/editor/ContentEditorHeader.tsx");
  const localeMenuSrc = readSrc(
    "components/editor/document-editor-parts/EditorLocaleMenu.tsx",
  );

  // Container ref wiring
  assert.match(docSrc, /const workspaceRef = useRef<HTMLDivElement>\(null\);/);
  assert.match(
    docSrc,
    /const properties = useEditorProperties\(!focus, false, workspaceRef\);/,
  );
  assert.match(
    docSrc,
    /<div\s+ref=\{workspaceRef\}\s+className="editor-workspace/,
  );

  // Header spacing & compact single-row meta bar in shared ContentEditorHeader
  assert.match(
    headerSrc,
    /<header className="mb-5 border-b border-border pb-4">/,
  );
  assert.match(headerSrc, /data-testid=\{barTestId\}/);
  assert.doesNotMatch(
    docSrc,
    /<header className="mb-8 border-b border-border pb-6">/,
  );

  const headerMatch = docSrc.match(
    /<ContentEditorHeader[\s\S]*?<\/ContentEditorHeader>/,
  );
  assert.ok(headerMatch, "compact document header must exist");
  const headerSlice = headerMatch[0];

  // Locale DropdownMenu replaces horizontal button bar while preserving switch/add/delete testids
  assert.match(headerSlice, /barTestId="editor-locale-bar"/);
  assert.match(localeMenuSrc, /data-testid="locale-dropdown-trigger"/);
  assert.match(localeMenuSrc, /<DropdownMenu>[\s\S]*?<DropdownMenuTrigger/);
  assert.match(localeMenuSrc, /data-testid=\{`locale-tab-\$\{v\.locale\}`\}/);
  assert.match(
    localeMenuSrc,
    /data-testid=\{`bar-delete-locale-\$\{v\.locale\}`\}/,
  );
  assert.match(localeMenuSrc, /data-testid="header-add-locale-btn"/);
  assert.match(
    localeMenuSrc,
    /至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」/,
  );
  assert.match(headerSlice, /saveStatusTestId="save-status"/);
  assert.match(headerSlice, /renderDocumentAiMenu\("bar"\)/);

  // Duplicate breadcrumb hidden when embeddedInWorkspace is true
  assert.match(
    headerSlice,
    /\{!embeddedInWorkspace && \([\s\S]*?data-testid="editor-header-breadcrumb"/,
  );

  // Properties panel still keeps full language management & deleted variants restore/purge
  assert.match(docSrc, /data-testid="properties-locale-list"/);
  assert.match(docSrc, /data-testid="deleted-variants-section"/);
});
