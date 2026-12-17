import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import * as ReactMod from "react";
import * as ReactDomClientMod from "react-dom/client";
import { createServer } from "vite";
import { exitPreviewHash, parsePreviewMode } from "../editor/previewMode.ts";
import { parseProjectHash } from "../utils/projectRoutes.ts";
import type { Project } from "../types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");
const adminRoot = path.resolve(__dirname, "../..");
const uiRequire = createRequire(
  path.join(adminRoot, "../../packages/ui/package.json"),
);
const { Window } = uiRequire("happy-dom") as {
  Window: new (options?: { url?: string }) => {
    HTMLElement: typeof HTMLElement;
    [key: string]: unknown;
  };
};

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("DocumentEditor exposes interactive preview toggle, Esc exit, and full read-only guards", () => {
  const src = readSrc("components/editor/DocumentEditor.tsx");
  const actionBarSrc = readSrc("components/editor/ContentEditorActionBar.tsx");

  // Dual-source preview state (interactive toggle + URL mode=preview deep link)
  assert.match(src, /localPreviewMode/);
  assert.match(src, /hashPreviewMode/);
  assert.match(
    src,
    /const previewMode = localPreviewMode \|\| hashPreviewMode/,
  );
  assert.match(src, /<ContentEditorActionBar\b/);
  assert.match(src, /<ContentEditorPreviewBanner\b/);
  assert.match(actionBarSrc, /data-testid="editor-preview-toggle"/);
  assert.match(actionBarSrc, /aria-pressed=\{previewMode\}/);
  assert.match(actionBarSrc, /data-testid="preview-banner"/);

  // Properties panel & move/governance controls must stay read-only in previewMode
  assert.match(src, /onOpenMoveModal && s\.writable && !previewMode/);
  assert.match(src, /disabled=\{!s\.writable \|\| s\.busy \|\| previewMode\}/);
  assert.match(src, /disabled=\{!s\.writable \|\| govBusy \|\| previewMode\}/);
  assert.match(
    src,
    /disabled=\{\s*!s\.writable \|\| !governanceDirty \|\| govBusy \|\| previewMode\s*\}/,
  );
  assert.match(
    src,
    /s\.writable &&\s*!previewMode &&\s*ref\?\.kind === "image"/,
  );

  // External image import wired across all three editors
  for (const editorFile of [
    "components/editor/DocumentEditor.tsx",
    "components/faqs/FaqEditorView.tsx",
    "components/snippets/SnippetEditorView.tsx",
  ]) {
    const content = readSrc(editorFile);
    assert.match(
      content,
      /importExternalImage=\{/,
      `${editorFile} must wire importExternalImage to KdocEditor`,
    );
  }
});

test("previewMode hash helpers stay compatible with interactive preview exit", () => {
  const hash =
    "#/projects/p1/spaces/s1/docs/d1?locale=zh-CN&mode=preview&blockId=b_123";
  assert.equal(parsePreviewMode(hash), true);
  const exited = exitPreviewHash(hash);
  assert.equal(parsePreviewMode(exited), false);
  assert.equal(
    exited,
    "#/projects/p1/spaces/s1/docs/d1?locale=zh-CN&blockId=b_123",
  );
});

test("WorkspaceSlot passes atomic parsedRoute.query to DocumentDeepLinkResolver so editor-to-preview transitions keep mode=preview and scenario=review", async () => {
  const win = new Window({
    url: "http://localhost:5173/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=editor&locale=zh-CN",
  });
  if (typeof win.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    win.ResizeObserver = MockResizeObserver;
  }
  if (typeof win.CSS === "undefined") {
    win.CSS = { escape: (value: string) => value };
  }
  const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    "window",
    "document",
    "navigator",
    "history",
    "location",
    "CSS",
    "DocumentFragment",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLFormElement",
    "Element",
    "Node",
    "HTMLDivElement",
    "HTMLSpanElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "matchMedia",
    "localStorage",
  ] as const;

  for (const key of globalKeys) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? win : win[key];
    if (value !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          typeof value === "function" && !/^[A-Z]/.test(key)
            ? (value as (...args: unknown[]) => unknown).bind(win)
            : value,
      });
    }
  }
  const savedActFlag = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  const viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  try {
    const { loadDemoServices } = (await viteServer.ssrLoadModule(
      "/src/services/demoServices.ts",
    )) as { loadDemoServices: () => Promise<unknown> };
    await loadDemoServices();
    await viteServer.ssrLoadModule(
      "/src/components/spaces/SpaceWorkspaceView.tsx",
    );
    await viteServer.ssrLoadModule(
      "/src/components/shell/DocumentDeepLinkResolver.tsx",
    );

    const { WorkspaceSlot } = (await viteServer.ssrLoadModule(
      "/src/components/shell/WorkspaceSlot.tsx",
    )) as { WorkspaceSlot: ReactMod.ComponentType<Record<string, unknown>> };

    const replacedUrls: string[] = [];
    const origReplaceState = (win.history as History).replaceState.bind(
      win.history,
    );
    (win.history as History).replaceState = (
      state: unknown,
      title: string,
      url?: string | URL | null,
    ) => {
      if (url != null) replacedUrls.push(String(url));
      return origReplaceState(state, title, url);
    };

    const project = {
      id: "project-airplm",
      orgId: "org-1",
      code: "AIRPLM",
      name: "AirPLM",
      description: "",
      team: "",
      contentCount: 0,
      sitesCount: 0,
      sites: [],
      risksCount: 0,
      membersCount: 0,
      lastVisited: "",
      lastUpdated: "",
      status: "active",
      defaultLocale: "zh-CN",
    } satisfies Project;

    const container = (win.document as Document).createElement("div");
    (win.document as Document).body.appendChild(container);
    const root = ReactDomClientMod.createRoot(container);

    const initialHash =
      "#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=editor&locale=zh-CN";
    const previewDeepLinkHash =
      "#/project/airplm/documents?documentId=doc-1&demo=editor&demo=fixture&scenario=review&mode=preview";

    let setHarnessRoute!: (hash: string) => void;
    const Harness: ReactMod.FC = () => {
      const [hash, setHash] = ReactMod.useState(initialHash);
      setHarnessRoute = setHash;
      const parsed = ReactMod.useMemo(() => parseProjectHash(hash), [hash]);
      return ReactMod.createElement(WorkspaceSlot, {
        currentProject: project,
        demo: true,
        activeRoute: parsed.route,
        parsedRoute: parsed,
        searchFocusRequest: 0,
        onSyncRouteFromHash: () => setHash((win.location as Location).hash),
      });
    };

    await ReactMod.act(async () => {
      root.render(ReactMod.createElement(Harness));
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    // Simulate AppRoot updating parsedRoute/activeRoute on hashchange *before*
    // any WorkspaceSlot-local hashchange listener executes: WorkspaceSlot must
    // still read mode=preview and scenario=review from parsedRoute.query.
    await ReactMod.act(async () => {
      setHarnessRoute(previewDeepLinkHash);
      for (let i = 0; i < 40 && replacedUrls.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    });

    const finalRedirect = replacedUrls.at(-1) ?? "";
    assert.match(finalRedirect, /mode=preview/);
    assert.match(finalRedirect, /scenario=review/);
    assert.equal(parsePreviewMode(finalRedirect), true);

    await ReactMod.act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  } finally {
    await viteServer.close();
    for (const key of globalKeys) {
      const desc = savedGlobals.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = savedActFlag;
  }
});
