import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveAsyncStateMode,
  formatPaginationSummary,
} from "../components/patterns/patternHelpers.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
} from "../services/projectAdminService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

test("P2-T056 AsyncState: mutually exclusive precedence and 401/403 unauthorized split", () => {
  assert.equal(
    resolveAsyncStateMode({
      state: "loading",
      error: { message: "boom", err: { status: 500 } },
    }),
    "loading",
  );
  assert.equal(
    resolveAsyncStateMode({
      error: { message: "expired", err: { status: 401 } },
    }),
    "unauthorized",
  );
  assert.equal(
    resolveAsyncStateMode({
      error: { message: "forbidden", err: { status: 403 } },
    }),
    "unauthorized",
  );
  assert.equal(
    resolveAsyncStateMode({
      error: { message: "unavailable", err: { status: 503 } },
    }),
    "error",
  );
  assert.equal(resolveAsyncStateMode({ state: "no-results" }), "no-results");
  assert.equal(resolveAsyncStateMode({ state: "empty" }), "empty");
});

test("P2-T056 PaginationBar: formats server totals and preserves masked/unknown cursor totals", () => {
  assert.equal(
    formatPaginationSummary({
      itemCount: 3,
      total: 6,
      pageNumber: 2,
      pageSize: 3,
    }),
    "显示 4–6 / 共 6 条（第 2 页）",
  );
  assert.equal(
    formatPaginationSummary({
      itemCount: 0,
      total: 0,
      pageNumber: 1,
      pageSize: 20,
    }),
    "共 0 条",
  );
  const maskedNext = formatPaginationSummary({
    itemCount: 2,
    total: null,
    pageNumber: 1,
    hasNext: true,
    maskedTotalHint: "服务端游标分页",
  });
  assert.match(maskedNext, /第 1 页 · 当前页 2 条/);
  assert.match(maskedNext, /存在下一页/);
  assert.match(maskedNext, /服务端游标分页/);
  assert.doesNotMatch(maskedNext, /共 \d+ 条/);

  const maskedEnd = formatPaginationSummary({
    itemCount: 1,
    total: null,
    pageNumber: 2,
    hasNext: false,
  });
  assert.equal(maskedEnd, "第 2 页 · 当前页 1 条（已到末页）");
});

test("P2-T056 ProjectAdminService.listVersions: supports single-page server cursor slices while keeping legacy no-arg full read", async () => {
  const fixture = new FixtureProjectAdminService();
  // Default no-arg call returns all fixture versions with nextCursor null
  const full = await fixture.listVersions("project-airplm");
  assert.equal(full.items.length, 3);
  assert.equal(full.nextCursor, null);

  // Cursor-sliced call returns exact page slices ordered by versionId ascending
  const page1 = await fixture.listVersions("project-airplm", { limit: 2 });
  assert.equal(page1.items.length, 2);
  assert.ok(
    page1.nextCursor,
    "page 1 must provide nextCursor when more items exist",
  );

  const page2 = await fixture.listVersions("project-airplm", {
    cursor: page1.nextCursor,
    limit: 2,
  });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.nextCursor, null);
  assert.notEqual(page2.items[0].versionId, page1.items[0].versionId);
  assert.notEqual(page2.items[0].versionId, page1.items[1].versionId);

  // HttpProjectAdminService single-page cursor mode passes exact limit/cursor query params
  const urls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({
        items: [page1.items[0]],
        nextCursor: "cur-2",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const http = new HttpProjectAdminService("/api/v1");
    const single = await http.listVersions("proj-1", {
      cursor: "cur-1",
      limit: 1,
    });
    assert.equal(single.items.length, 1);
    assert.equal(single.nextCursor, "cur-2");
    assert.equal(urls.length, 1);
    assert.match(urls[0], /limit=1/);
    assert.match(urls[0], /cursor=cur-1/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T056 patterns architecture: exports required components, separates TanStack adapter, and bans client sorting/slicing", () => {
  const indexSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/patterns/index.ts"),
    "utf8",
  );
  for (const mod of [
    "AsyncState",
    "ConfirmAction",
    "DataTable",
    "FilterToolbar",
    "FormActions",
    "FormField",
    "PageHeader",
    "PaginationBar",
    "Section",
    "StatusBadge",
  ]) {
    assert.match(
      indexSrc,
      new RegExp(mod),
      `patterns/index.ts must export ${mod}`,
    );
  }
  assert.doesNotMatch(
    indexSrc,
    /TanStackDataTable/,
    "patterns/index.ts must keep optional TanStackDataTable separated from base pattern bundle",
  );

  const pageHeaderSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/patterns/PageHeader.tsx"),
    "utf8",
  );
  for (const composition of ["ListPage", "SettingsPage", "DetailPage"]) {
    assert.match(
      pageHeaderSrc,
      new RegExp(`export (?:const|function) ${composition}\\b`),
      `PageHeader.tsx must define ${composition} page composition`,
    );
  }

  const tanstackSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/patterns/TanStackDataTable.tsx"),
    "utf8",
  );
  assert.match(tanstackSrc, /manualPagination:\s*true/);
  assert.match(tanstackSrc, /manualSorting:\s*true/);
  assert.doesNotMatch(
    tanstackSrc,
    /createSortedRowModel|createPaginatedRowModel|createFilteredRowModel|getSortedRowModel|getPaginationRowModel|getFilteredRowModel/,
  );

  const dataTableSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/patterns/DataTable.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    dataTableSrc,
    /(?:from|import\s*\()\s*["']@tanstack\/react-table["']/,
  );
});

test("P2-T056 samples & compat convergence: OrganizationSettings, VersionManagementView, ConsoleLayout, ListStates, and showcase", () => {
  const orgSrc = fs.readFileSync(
    path.join(
      adminSrcRoot,
      "components/organizations/OrganizationSettings.tsx",
    ),
    "utf8",
  );
  assert.match(orgSrc, /SettingsPage/);
  assert.match(orgSrc, /Section/);
  assert.match(orgSrc, /FormField/);
  assert.match(orgSrc, /FormActions/);
  assert.match(orgSrc, /AsyncState/);
  assert.match(orgSrc, /ConfirmAction/);
  assert.doesNotMatch(orgSrc, /OverlayDialog/);
  assert.doesNotMatch(orgSrc, /console-input|console-button|console-panel/);

  const verSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/versions/VersionManagementView.tsx"),
    "utf8",
  );
  assert.match(verSrc, /ListPage/);
  assert.match(verSrc, /FilterToolbar/);
  assert.match(verSrc, /DataTable/);
  assert.match(verSrc, /StatusBadge/);
  assert.match(verSrc, /AsyncState/);
  assert.match(verSrc, /FormField/);
  assert.match(verSrc, /FormActions/);
  assert.match(verSrc, /SheetContent/);
  assert.match(verSrc, /DialogContent/);
  assert.doesNotMatch(verSrc, /EditorDialog|UiSelect|useDialogAccessibility/);
  assert.doesNotMatch(
    verSrc,
    /bg-emerald-50|bg-amber-50|bg-rose-50|text-slate-/,
  );

  assert.equal(
    fs.existsSync(
      path.join(adminSrcRoot, "components/common/ConsoleLayout.tsx"),
    ),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(adminSrcRoot, "components/common/ListStates.tsx")),
    false,
  );

  const spaceWorkspaceSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );
  assert.match(spaceWorkspaceSrc, /from "\.\.\/patterns\/index\.ts"/);

  const showcaseSrc = fs.readFileSync(
    path.join(adminSrcRoot, "components/dev/UiShowcasePage.tsx"),
    "utf8",
  );
  assert.match(showcaseSrc, /ShowcasePatternsSection/);
  assert.doesNotMatch(
    showcaseSrc,
    /common\/(?:Select|OverlayDialog|DatePicker)/,
  );
});
