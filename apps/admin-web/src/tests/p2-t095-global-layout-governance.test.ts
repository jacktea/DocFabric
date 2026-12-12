import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("AssetManagementView: folder sidebar collapses with persisted assetFolderCollapsed and inspector switches to Sheet drawer via container breakpoint", () => {
  const assetSrc = readSrc("components/assets/AssetManagementView.tsx");

  // Layout preference & container breakpoint integration
  assert.match(assetSrc, /useLayoutPreferencesOptional/);
  assert.match(assetSrc, /assetFolderCollapsed/);
  assert.match(assetSrc, /setAssetFolderCollapsed/);
  assert.match(assetSrc, /useContainerBreakpoint\(/);
  assert.match(assetSrc, /INLINE_INSPECTOR_MIN_WIDTH/);

  // Legacy hardcoded xl fixed overlay removed
  assert.doesNotMatch(assetSrc, /max-xl:fixed/);
  assert.doesNotMatch(
    assetSrc,
    /window\.matchMedia\(["']\(min-width:\s*1280px\)["']\)/,
  );

  // Desktop folder collapse/expand buttons and focus management
  assert.match(assetSrc, /data-testid="asset-folder-collapse-btn"/);
  assert.match(assetSrc, /data-testid="asset-folder-expand-btn"/);
  assert.match(assetSrc, /panel_left_close/);
  assert.match(assetSrc, /panel_left_open/);

  // Drawer Sheet with focus restoration
  assert.match(assetSrc, /data-testid="asset-inspector-drawer"/);
  assert.match(assetSrc, /restoreInspectorFocus/);
  assert.match(assetSrc, /onCloseAutoFocus/);
  assert.match(assetSrc, /openAssetInspector/);
});

test("SiteNavigationTab: converges from 3 columns to 2 columns and moves available content list to on-demand Sheet drawer", () => {
  const navSrc = readSrc("components/sites/SiteNavigationTab.tsx");

  // 2-column layout replacing 3-column 220px + tree + 270px
  assert.doesNotMatch(navSrc, /xl:grid-cols-\[220px_minmax\(0,1fr\)_270px\]/);
  assert.match(navSrc, /xl:grid-cols-\[minmax\(0,1fr\)_288px\]/);

  // On-demand Sheet trigger with live count and focus restoration
  assert.match(navSrc, /data-testid="site-nav-available-btn"/);
  assert.match(navSrc, /可用内容 \(\{availableCount\}\)/);
  assert.match(
    navSrc,
    /<Sheet open=\{availableOpen\} onOpenChange=\{setAvailableOpen\}>/,
  );
  assert.match(navSrc, /availableTriggerRef\.current\?\.focus/);
  assert.match(navSrc, /<PublishBadge/);
});

test("ApiContractOperationsTab & ApiContractSchemasTab: remove xl:w-56 Tag sidebar and merge filters into 2-column xl:w-72 layout", () => {
  const opsSrc = readSrc("components/api/ApiContractOperationsTab.tsx");
  const schemasSrc = readSrc("components/api/ApiContractSchemasTab.tsx");
  const cssSrc = readSrc("index.css");

  // 3-column tag sidebar removed in favor of integrated filter header
  assert.doesNotMatch(opsSrc, /xl:w-56/);
  assert.doesNotMatch(opsSrc, /xl:w-80/);
  assert.match(opsSrc, /xl:w-72/);
  assert.match(opsSrc, /<SelectControl[\s\S]*?aria-label="按 Tag 过滤"/);
  assert.match(opsSrc, /id="contract-operation-search"/);
  assert.match(opsSrc, /data-testid="api-operation-detail"/);

  // Schemas tab aligned with xl:w-72 & detail testid
  assert.match(schemasSrc, /xl:w-72/);
  assert.match(schemasSrc, /id="contract-schema-search"/);
  assert.match(schemasSrc, /data-testid="api-schema-detail"/);

  // Console container delays px-8 until 2xl so 1280px keeps >= 700px detail width
  assert.match(cssSrc, /\.console-container[\s\S]*?2xl:px-8/);
});

test("SiteThemeTab: relaxes 1280px template card grid to 3 columns and adds wide expanded preview Dialog", () => {
  const themeSrc = readSrc("components/sites/SiteThemeTab.tsx");

  assert.doesNotMatch(themeSrc, /\bxl:grid-cols-5\b/);
  assert.match(themeSrc, /lg:grid-cols-3 2xl:grid-cols-5/);

  assert.match(themeSrc, /data-testid="theme-preview-expand-btn"/);
  assert.match(themeSrc, /放大预览/);
  assert.match(themeSrc, /expandedPreviewOpen/);
  assert.match(themeSrc, /data-testid="theme-preview-expanded-desktop"/);
  assert.match(themeSrc, /expandTriggerRef\.current\?\.focus/);
});

test("ProjectHub & DetailHeader: hide placeholder stats outside demo mode and suppress duplicate breadcrumbs on TopBar-backed detail pages", () => {
  const hubSrc = readSrc("components/hub/ProjectHub.tsx");
  const pageHeaderSrc = readSrc("components/patterns/PageHeader.tsx");
  const spaceSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  const siteSrc = readSrc("components/sites/SiteManagementView.tsx");
  const apiDetailSrc = readSrc("components/api/ApiDefinitionDetailView.tsx");

  // ProjectHub hides "未提供" metric placeholders when !demo
  assert.doesNotMatch(hubSrc, /未提供/);
  assert.doesNotMatch(hubSrc, /内容、站点及成员统计暂不可用/);
  assert.match(hubSrc, /\{demo && \(/);

  // DetailHeader supports hideBreadcrumb (default true to align with TopBar-backed detail pages) and callers pass it
  assert.match(pageHeaderSrc, /hideBreadcrumb\?: boolean;/);
  assert.match(pageHeaderSrc, /hideBreadcrumb = true/);
  assert.match(pageHeaderSrc, /\{!hideBreadcrumb && \(/);

  assert.match(spaceSrc, /<DetailHeader[\s\S]*?hideBreadcrumb/);
  assert.match(siteSrc, /hideBreadcrumb:\s*true/);
  assert.match(apiDetailSrc, /hideBreadcrumb:\s*true/);
});
