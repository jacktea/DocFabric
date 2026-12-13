import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import * as ReactMod from "react";
import * as ReactDomClientMod from "react-dom/client";
import { createServer, type ViteDevServer } from "vite";
import { HttpDocumentService } from "../services/documentService.ts";
import { HttpSpaceService } from "../services/spaceService.ts";
import { clearHttpCache, setHttpPrincipal } from "../services/http.ts";
import type { DataTableColumn } from "../components/patterns/DataTable.tsx";

const adminRoot = path.resolve(import.meta.dirname, "../..");
const uiRequire = createRequire(
  path.join(adminRoot, "../../packages/ui/package.json"),
);
const { Window } = uiRequire("happy-dom") as {
  Window: new (options?: { url?: string }) => {
    HTMLElement: typeof HTMLElement;
    [key: string]: unknown;
  };
};

function installDom() {
  const win = new Window({ url: "http://localhost:5173/" });
  const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "Element",
    "Node",
    "NodeFilter",
    "DocumentFragment",
    "TreeWalker",
    "DOMRect",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "MutationObserver",
    "getComputedStyle",
  ] as const;
  for (const key of globals) {
    const value = key === "window" ? win : win[key];
    if (value !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
  }
}

let viteServer: ViteDevServer;
let DataTable: ReactMod.ComponentType<Record<string, unknown>>;

before(async () => {
  installDom();
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  viteServer = await createServer({
    root: adminRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  ({ DataTable } = (await viteServer.ssrLoadModule(
    "/src/components/patterns/DataTable.tsx",
  )) as { DataTable: typeof DataTable });
});

after(async () => {
  await viteServer?.close();
});

test("P8-T028: DataTable 行级 React.memo 运行期 render counter 在无关状态更新与单行变更下零击穿", async () => {
  type RowItem = { id: string; label: string };
  const rowRenderCounts = new Map<string, number>();
  const stableRowKey = (row: RowItem) => row.id;

  const RowCell = ({ row }: { row: RowItem }) => {
    rowRenderCounts.set(row.id, (rowRenderCounts.get(row.id) ?? 0) + 1);
    return ReactMod.createElement("span", null, row.label);
  };

  let triggerToastUpdate!: () => void;
  let triggerRow0Update!: () => void;

  function Harness() {
    const [toastText, setToastText] = ReactMod.useState("");
    const [filterText, setFilterText] = ReactMod.useState("");
    const [rows, setRows] = ReactMod.useState<RowItem[]>([
      { id: "r1", label: "Row 1" },
      { id: "r2", label: "Row 2" },
      { id: "r3", label: "Row 3" },
    ]);
    const columns = ReactMod.useMemo<DataTableColumn<RowItem>[]>(
      () => [
        {
          id: "label",
          header: "Label",
          cell: (row) => ReactMod.createElement(RowCell, { row }),
        },
      ],
      [],
    );
    const onReset = ReactMod.useCallback(() => setFilterText(""), []);
    triggerToastUpdate = () => {
      setToastText((prev) => prev + "!");
      setFilterText((prev) => prev + "x");
    };
    triggerRow0Update = () => {
      setRows((prev) => [
        { id: "r1", label: prev[0]!.label + "+" },
        prev[1]!,
        prev[2]!,
      ]);
    };
    return ReactMod.createElement(
      "div",
      null,
      ReactMod.createElement("span", { "data-toast": toastText }, filterText),
      ReactMod.createElement(DataTable, {
        ariaLabel: "Render Counter Table",
        columns,
        rows,
        getRowKey: stableRowKey,
        onResetFilters: onReset,
      }),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);
  try {
    await ReactMod.act(async () => {
      root.render(ReactMod.createElement(Harness));
    });
    assert.deepEqual(
      [
        rowRenderCounts.get("r1"),
        rowRenderCounts.get("r2"),
        rowRenderCounts.get("r3"),
      ],
      [1, 1, 1],
    );

    // Parent toast / filter input state updates must trigger 0 row re-renders.
    await ReactMod.act(async () => {
      triggerToastUpdate();
    });
    await ReactMod.act(async () => {
      triggerToastUpdate();
    });
    assert.deepEqual(
      [
        rowRenderCounts.get("r1"),
        rowRenderCounts.get("r2"),
        rowRenderCounts.get("r3"),
      ],
      [1, 1, 1],
      "toast/filter input state updates must not re-render memoized DataTable rows",
    );

    // Updating only row 1 must re-render r1 once and leave r2/r3 untouched.
    await ReactMod.act(async () => {
      triggerRow0Update();
    });
    assert.deepEqual(
      [
        rowRenderCounts.get("r1"),
        rowRenderCounts.get("r2"),
        rowRenderCounts.get("r3"),
      ],
      [2, 1, 1],
      "single row mutation must leave sibling rows at 1 render",
    );
  } finally {
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
  }
});

test("P8-T028: DataTable 业务调用方稳定依赖、SplitBlockRow HTML memo 与受限 listAll 防循环/分页收敛", async () => {
  // 1. Static assertions ensuring residual memo bypasses stay fixed.
  const siteMgmt = fs.readFileSync(
    path.join(adminRoot, "src/components/sites/SiteManagementView.tsx"),
    "utf8",
  );
  assert.doesNotMatch(siteMgmt, /getRowKey=\{\(s\) =>/);
  assert.doesNotMatch(siteMgmt, /onResetFilters=\{\(\) =>/);

  const siteSources = fs.readFileSync(
    path.join(adminRoot, "src/components/sites/SiteSourcesTab.tsx"),
    "utf8",
  );
  assert.match(siteSources, /rowsRef\.current\.indexOf/);
  assert.doesNotMatch(siteSources, /getRowKey=\{\(row\) =>/);

  const spaceTrash = fs.readFileSync(
    path.join(adminRoot, "src/components/spaces/SpaceTrashTab.tsx"),
    "utf8",
  );
  assert.match(spaceTrash, /useCallback\(/);
  assert.doesNotMatch(spaceTrash, /getRowKey=\{\(item\) =>/);

  const faqMgmt = fs.readFileSync(
    path.join(adminRoot, "src/components/faqs/FaqManagementView.tsx"),
    "utf8",
  );
  assert.match(faqMgmt, /listPagination = useMemo/);
  assert.doesNotMatch(faqMgmt, /getRowKey=\{\(row\) =>/);

  const kdocDiff = fs.readFileSync(
    path.resolve(
      adminRoot,
      "../../packages/kdoc-diff/src/react/KdocDiffView.tsx",
    ),
    "utf8",
  );
  assert.match(kdocDiff, /const \{ leftHtml, rightHtml \} = useMemo\(/);

  const faqGenModal = fs.readFileSync(
    path.join(adminRoot, "src/components/ai/GenerateFaqDraftsModal.tsx"),
    "utf8",
  );
  assert.doesNotMatch(faqGenModal, /\.listDocuments\(/);
  assert.match(faqGenModal, /listDocumentsPage\(/);

  // 2. Duplicate/oscillating cursor guard on HttpDocumentService.listDocuments and HttpSpaceService.listOwnerCandidates.
  clearHttpCache();
  setHttpPrincipal("t028-guard");
  let docCalls = 0;
  let ownerCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/projects/p1/spaces")) {
      return Response.json({ items: [], nextCursor: null });
    }
    if (url.includes("/projects/p1/documents")) {
      docCalls += 1;
      // Oscillate cursors cur_a <-> cur_b to trigger loop protection cleanly.
      const cursor = url.includes("cursor=cur_a") ? "cur_b" : "cur_a";
      return Response.json({
        items: [],
        nextCursor: cursor,
      });
    }
    if (url.includes("/projects/p1/space-owner-candidates")) {
      ownerCalls += 1;
      const cursor = url.includes("cursor=c1") ? "c2" : "c1";
      return Response.json({ items: [], nextCursor: cursor });
    }
    return Response.json({
      id: "p1",
      organizationId: "o1",
      name: "P1",
      defaultLocale: "en",
      status: "active",
      authorization: { principalId: "u1", role: "administrator" },
      metadataVersion: "mv1",
    });
  }) as typeof fetch;

  try {
    const docSvc = new HttpDocumentService(
      "http://api.test/api/v1",
      () => ({}),
    );
    await docSvc.listDocuments("p1");
    assert.ok(
      docCalls <= 3,
      `repeating cursor should break early, got ${docCalls}`,
    );

    const spaceSvc = new HttpSpaceService("http://api.test/api/v1", () => ({}));
    await spaceSvc.listOwnerCandidates("p1", { kind: "team" });
    assert.ok(
      ownerCalls <= 3,
      `repeating cursor should break early, got ${ownerCalls}`,
    );
  } finally {
    globalThis.fetch = origFetch;
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8-EXIT: AssetPreview 对 previewState=ready 的 SVG 只取衍生预览不读原件，且卸载后中止延迟回调", async () => {
  const { AssetPreview, LazyAssetPreview } = (await viteServer.ssrLoadModule(
    "/src/components/assets/AssetPreview.tsx",
  )) as {
    AssetPreview: ReactMod.ComponentType<Record<string, unknown>>;
    LazyAssetPreview: ReactMod.ComponentType<Record<string, unknown>>;
  };

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);

  let readyPreviewCalls = 0;
  let readyVectorCalls = 0;
  let unavailPreviewCalls = 0;
  let unavailVectorCalls = 0;

  await ReactMod.act(async () => {
    root.render(
      ReactMod.createElement(
        ReactMod.Fragment,
        null,
        ReactMod.createElement(AssetPreview, {
          assetId: "ast-svg-ready",
          version: 1,
          mediaType: "image/svg+xml",
          alt: "ready svg",
          image: {
            inspection: {
              kind: "vector",
              contentStatus: "verified",
              canInsertImage: true,
              width: 24,
              height: 12,
            },
            previewState: "ready",
          },
          loadPreview: async () => {
            readyPreviewCalls += 1;
            return {
              preview: {
                mediaType: "image/png",
                content:
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              },
            };
          },
          loadVector: async () => {
            readyVectorCalls += 1;
            return { mediaType: "image/svg+xml", content: "PHN2Zy8+" };
          },
        }),
        ReactMod.createElement(AssetPreview, {
          assetId: "ast-svg-unavail",
          version: 1,
          mediaType: "image/svg+xml",
          alt: "unavail svg",
          image: {
            inspection: {
              kind: "vector",
              contentStatus: "verified",
              canInsertImage: true,
            },
            previewState: "unavailable",
          },
          loadPreview: async () => {
            unavailPreviewCalls += 1;
            return {};
          },
          loadVector: async () => {
            unavailVectorCalls += 1;
            return { mediaType: "image/svg+xml", content: "PHN2Zy8+" };
          },
        }),
      ),
    );
  });

  assert.equal(
    readyPreviewCalls,
    1,
    "previewState=ready SVG must request derived preview",
  );
  assert.equal(
    readyVectorCalls,
    0,
    "previewState=ready SVG must not fetch original /content bytes",
  );
  assert.equal(unavailPreviewCalls, 0);
  assert.equal(
    unavailVectorCalls,
    1,
    "previewState=unavailable SVG falls back to direct vector read",
  );

  // LazyAssetPreview: if IntersectionObserver delivers after unmount (folder switch),
  // it must not mount AssetPreview or trigger loadVector.
  const origIO = globalThis.IntersectionObserver;
  let capturedCb:
    ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
  globalThis.IntersectionObserver = class FakeIO {
    constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
      capturedCb = cb;
    }
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;

  let lazyVectorCalls = 0;
  try {
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(LazyAssetPreview, {
          assetId: "ast-svg-stale",
          version: 1,
          mediaType: "image/svg+xml",
          alt: "stale svg",
          image: {
            inspection: {
              kind: "vector",
              contentStatus: "verified",
              canInsertImage: true,
            },
            previewState: "unavailable",
          },
          loadVector: async () => {
            lazyVectorCalls += 1;
            return { mediaType: "image/svg+xml", content: "PHN2Zy8+" };
          },
        }),
      );
    });
    // Unmount (simulating immediate folder switch).
    await ReactMod.act(async () => {
      root.render(null);
    });
    // Fire late IntersectionObserver notification after unmount.
    await ReactMod.act(async () => {
      capturedCb?.([{ isIntersecting: true }]);
    });
    assert.equal(
      lazyVectorCalls,
      0,
      "unmounted LazyAssetPreview must ignore late IntersectionObserver callbacks",
    );
  } finally {
    globalThis.IntersectionObserver = origIO;
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
  }
});
