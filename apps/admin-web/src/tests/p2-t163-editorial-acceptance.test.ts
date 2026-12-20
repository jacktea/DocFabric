import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  NAVIGATION_REQUEST_EVENT,
  navigateHashWithGuard,
  type NavigationRequestDetail,
} from "../utils/navigationGuard.ts";

const adminSrcRoot = path.resolve(import.meta.dirname, "..");
const readSrc = (rel: string) =>
  fs.readFileSync(path.join(adminSrcRoot, rel), "utf8");

test("navigateHashWithGuard only commits the hash when no mounted editor vetoes", () => {
  const originalWindow = globalThis.window;
  class FakeWindow extends EventTarget {
    location = { hash: "#/projects/p/documents" };
  }
  const fakeWindow = new FakeWindow();
  // @ts-expect-error test double for the browser window
  globalThis.window = fakeWindow;
  try {
    navigateHashWithGuard("#/projects/p/documents");
    assert.equal(fakeWindow.location.hash, "#/projects/p/documents");

    // No listener: the guarded navigation commits like a normal hash change.
    navigateHashWithGuard("#/projects/p/overview");
    assert.equal(fakeWindow.location.hash, "#/projects/p/overview");

    // A mounted dirty editor cancels the request and keeps the current route.
    const seen: string[] = [];
    const veto = (event: Event) => {
      const detail = (event as CustomEvent<NavigationRequestDetail>).detail;
      seen.push(detail.hash);
      event.preventDefault();
    };
    fakeWindow.addEventListener(NAVIGATION_REQUEST_EVENT, veto);
    navigateHashWithGuard("#/projects/p/documents");
    assert.deepEqual(seen, ["#/projects/p/documents"]);
    assert.equal(fakeWindow.location.hash, "#/projects/p/overview");

    // After the editor leaves (listener removed), navigation works again.
    fakeWindow.removeEventListener(NAVIGATION_REQUEST_EVENT, veto);
    navigateHashWithGuard("#/projects/p/documents");
    assert.equal(fakeWindow.location.hash, "#/projects/p/documents");

    // Hash targets without a leading "#" normalize against window.location.hash.
    const normalizedSeen: string[] = [];
    const spy = (event: Event) => {
      const detail = (event as CustomEvent<NavigationRequestDetail>).detail;
      normalizedSeen.push(detail.hash);
    };
    fakeWindow.addEventListener(NAVIGATION_REQUEST_EVENT, spy);
    navigateHashWithGuard("/projects/p/documents");
    assert.deepEqual(normalizedSeen, []);
    assert.equal(fakeWindow.location.hash, "#/projects/p/documents");

    navigateHashWithGuard("/projects/p/overview");
    assert.deepEqual(normalizedSeen, ["#/projects/p/overview"]);
    assert.equal(fakeWindow.location.hash, "#/projects/p/overview");
    fakeWindow.removeEventListener(NAVIGATION_REQUEST_EVENT, spy);
  } finally {
    globalThis.window = originalWindow;
  }
});

test("shell routes and CommandPalette navigation go through the navigation guard", () => {
  const app = readSrc("AppRoot.tsx");
  assert.match(
    app,
    /import \{[\s\S]*navigateHashWithGuard[\s\S]*\} from "\.\/utils\/navigationGuard\.ts"/,
  );
  assert.match(app, /NAVIGATION_REQUEST_EVENT/);
  assert.match(
    app,
    /const handleSelectProject = \(project: Project\) => \{\s*navigateHashWithGuard\(/,
  );
  assert.match(
    app,
    /onCreateFromTemplateFromPalette=\{\(\) => \{\s*navigateHashWithGuard\(\s*buildProjectSectionHash\(currentProject\.id, "templates"/,
  );
  assert.doesNotMatch(app, /buildAllDocumentsHash/);
  assert.match(
    app,
    /navigateHashWithGuard\(buildSpacesListHash\(currentProject\.id, \{ demo \}\)\)/,
  );
  assert.match(
    app,
    /onOpenDocumentFromPalette=\{[\s\S]*navigateHashWithGuard\(/,
  );
  assert.match(
    app,
    /onSelectSpaceFromPalette=\{[\s\S]*navigateHashWithGuard\(/,
  );
  assert.doesNotMatch(
    app,
    /onOpenDocumentFromPalette=\{[\s\S]{0,200}window\.location\.hash =/,
  );

  const settings = readSrc("components/settings/ProjectSettingsView.tsx");
  assert.match(settings, /NAVIGATION_REQUEST_EVENT/);
  assert.match(settings, /approvedLeaveHashRef/);

  const editor = readSrc("components/editor/DocumentEditor.tsx");
  assert.match(editor, /NAVIGATION_REQUEST_EVENT/);
  assert.match(editor, /requestNavigation/);
  assert.match(editor, /event\.preventDefault\(\)/);
  assert.match(editor, /setPendingLeaveHash\(target\)/);
  const overlays = readSrc(
    "components/editor/document-editor-parts/EditorOverlays.tsx",
  );
  assert.match(overlays, /离开当前编辑页面/);
});

test("document-scoped reviewer candidates request stays inside the API limit", () => {
  const hook = readSrc("components/editor/useEditorialReviewerCandidates.ts");
  assert.match(hook, /\{ limit: 50 \}/);
  assert.doesNotMatch(hook, /limit: 100/);
});

test("top bar command palette trigger keeps its accessible name matching the visible label", () => {
  const shell = readSrc("components/shell/ProjectAppShell.tsx");
  assert.doesNotMatch(shell, /aria-label="打开命令面板"/);
  assert.match(shell, /<span className="sr-only">打开<\/span>/);
  assert.match(shell, /<span className="hidden lg:inline">命令面板<\/span>/);
});

test("P2-T163 acceptance script keeps the required coverage anchors", () => {
  const script = fs.readFileSync(
    path.resolve(
      adminSrcRoot,
      "../../../scripts/p2-t163-editorial-productivity-e2e.mjs",
    ),
    "utf8",
  );
  for (const anchor of [
    "0017 -> 0018",
    "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL",
    "NODE_IN_USE",
    "inlineMissingSnippets",
    "templateMeta",
    "revision-zen-exit-btn",
    "离开当前编辑页面",
    "axe critical/serious",
    "pageerror",
    "publicationSnapshot",
  ]) {
    assert.ok(script.includes(anchor), `missing acceptance anchor: ${anchor}`);
  }
});
