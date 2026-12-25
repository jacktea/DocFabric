import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const adminRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(adminRoot, "../..");
const srcRoot = join(adminRoot, "src");
const kdocSrcRoot = join(repoRoot, "packages/kdoc-editor/src");
const kdocDiffSrcRoot = join(repoRoot, "packages/kdoc-diff/src");
const uiSrcRoot = join(repoRoot, "packages/ui/src");

function collectSources(dir, exts = /\.(?:ts|tsx)$/) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "tests" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSources(full, exts));
    } else if (exts.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function relFromRepo(filePath) {
  return relative(repoRoot, filePath).replace(/\\/g, "/");
}

// 1. Package manifest guardrails (no direct Radix/BaseUI or legacy material-symbols;
// embeddable kdoc-editor & kdoc-diff stay decoupled from @docfabric/ui and Tailwind)
for (const pkgPath of [
  join(adminRoot, "package.json"),
  join(repoRoot, "packages/kdoc-editor/package.json"),
  join(repoRoot, "packages/kdoc-diff/package.json"),
]) {
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const pkgRel = relFromRepo(pkgPath);
  const isEmbeddablePkg =
    pkgRel === "packages/kdoc-editor/package.json" ||
    pkgRel === "packages/kdoc-diff/package.json";
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ]) {
    for (const dep of Object.keys(pkg[section] ?? {})) {
      if (
        dep === "radix-ui" ||
        dep.startsWith("@radix-ui/") ||
        dep.startsWith("@base-ui/")
      ) {
        throw new Error(
          `${pkgRel} must not directly depend on ${dep}; import shared primitives from @docfabric/ui.`,
        );
      }
      if (dep === "material-symbols") {
        throw new Error(
          `${pkgRel} must not depend on retired material-symbols; icons map through @docfabric/ui lucide-react.`,
        );
      }
      if (
        isEmbeddablePkg &&
        (dep === "@docfabric/ui" ||
          dep === "tailwindcss" ||
          dep.startsWith("@tailwindcss/"))
      ) {
        throw new Error(
          `${pkgRel} must remain self-contained and must not depend on ${dep}.`,
        );
      }
      if (
        pkgRel === "packages/kdoc-diff/package.json" &&
        (dep === "@tiptap/react" || dep === "@tiptap/pm")
      ) {
        throw new Error(
          `${pkgRel} must not depend on Tiptap editing runtime (${dep}).`,
        );
      }
    }
  }
}

// 2. Retired shims must stay deleted on disk
const inventoryPath = join(
  repoRoot,
  "docs/design/admin-ui-migration-inventory.json",
);
const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
const retiredShims = Array.isArray(inventory.retired_shims)
  ? inventory.retired_shims
  : [];

const expectedRetiredPaths = [
  "apps/admin-web/src/components/common/ConsoleLayout.tsx",
  "apps/admin-web/src/components/common/DatePicker.tsx",
  "apps/admin-web/src/components/common/Icon.tsx",
  "apps/admin-web/src/components/common/ListStates.tsx",
  "apps/admin-web/src/components/common/OverlayDialog.tsx",
  "apps/admin-web/src/components/common/Select.tsx",
  "apps/admin-web/src/components/common/datePickerModel.ts",
  "apps/admin-web/src/components/common/dialogA11y.ts",
  "apps/admin-web/src/theme/ThemeProvider.tsx",
  "apps/admin-web/src/theme/consoleThemes.ts",
  "packages/kdoc-editor/src/react/chrome/dialogA11y.ts",
  "apps/admin-web/src/components/documents/DocumentSavedViews.tsx",
  "apps/admin-web/src/components/documents/DocumentSummaryStrip.tsx",
];

for (const retiredPath of new Set([
  ...expectedRetiredPaths,
  ...retiredShims.map((item) => item.path),
])) {
  if (existsSync(join(repoRoot, retiredPath))) {
    throw new Error(`Retired legacy shim still exists on disk: ${retiredPath}`);
  }
}

// 3. Admin-UI TSX migration inventory completeness (100% active TSX coverage)
const activeTsxFiles = [
  ...collectSources(srcRoot, /\.tsx$/),
  ...collectSources(kdocSrcRoot, /\.tsx$/),
  ...collectSources(kdocDiffSrcRoot, /\.tsx$/),
  ...collectSources(uiSrcRoot, /\.tsx$/),
].map(relFromRepo);

const inventoryByPath = new Map();
for (const entry of inventory.files ?? []) {
  if (inventoryByPath.has(entry.path)) {
    throw new Error(`Duplicate inventory entry: ${entry.path}`);
  }
  if (!existsSync(join(repoRoot, entry.path))) {
    throw new Error(`Inventory references missing file: ${entry.path}`);
  }
  if (entry.status !== "Done" || !entry.evidence) {
    throw new Error(
      `Inventory entry ${entry.path} is not closed (status=${entry.status}, evidence=${entry.evidence}).`,
    );
  }
  inventoryByPath.set(entry.path, entry);
}

for (const tsxRel of activeTsxFiles) {
  if (!inventoryByPath.has(tsxRel)) {
    throw new Error(
      `TSX file missing from admin-ui-migration-inventory.json: ${tsxRel}`,
    );
  }
}

// 4. ConsoleIcon map coverage
const iconSource = readFileSync(join(uiSrcRoot, "components/icon.tsx"), "utf8");
if (/material-symbols/i.test(iconSource)) {
  throw new Error(
    "packages/ui/src/components/icon.tsx must not fall back to material-symbols.",
  );
}
const iconKeys = new Set(
  [...iconSource.matchAll(/^\s+(?:"([^"]+)"|([a-z0-9_]+)):/gm)].map(
    (m) => m[1] || m[2],
  ),
);

// 5. Global static boundary patterns
const directRadixPattern =
  /from\s+["'](?:radix-ui(?:\/[^"']*)?|@radix-ui\/[^"']+|@base-ui\/[^"']+)["']/;
const tanstackImportPattern =
  /from\s+["']@tanstack\/react-table(?:\/[^"']*)?["']/;
const clientRowModelPattern =
  /\b(?:createSortedRowModel|createPaginatedRowModel|createFilteredRowModel|getSortedRowModel|getPaginationRowModel|getFilteredRowModel)\b/;
const legacyShimImportPattern =
  /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|theme\/(?:ThemeProvider|consoleThemes)|material-symbols)/;
const editorDialogImportPattern =
  /\bEditorDialog\b|from\s+["'][^"']*chrome\/EditorDialog/;
const legacyCssClassPattern =
  /\b(?:editor-action|editor-primary|editor-action-select|editor-input|console-button|console-button-primary|console-input|console-nav-label|console-nav-item|console-panel|console-page-title|material-symbols-outlined|bg-brand-\d+|text-brand-\d+|border-brand-\d+|indigo-\d+)\b/;

// 6. Explicit documented whitelists for native HTML / SVG / contenteditable controls
const NATIVE_INPUT_WHITELIST = new Map([
  [
    "apps/admin-web/src/components/api/ImportRevisionDialog.tsx",
    "Native <input type=file/checkbox> for OpenAPI file upload and dry-run/overwrite options.",
  ],
  [
    "apps/admin-web/src/components/transfer/ImportFileDropzone.tsx",
    "Native <input type=file> for Markdown / Word / ZIP import file selection.",
  ],
  [
    "apps/admin-web/src/components/spaces/FileUploadDialog.tsx",
    "Native <input type=file multiple> for Space leaf file document batch upload (P2-T170).",
  ],
  [
    "apps/admin-web/src/components/spaces/FileNewVersionDialog.tsx",
    "Native <input type=file> for uploading a new immutable file document version (P2-T172).",
  ],
  [
    "apps/admin-web/src/components/assets/AssetManagementView.tsx",
    "Native <input type=file> asset uploader and [data-asset-select] row/card batch-selection checkboxes.",
  ],
  [
    "apps/admin-web/src/components/assets/asset-parts/AssetManagementDialogs.tsx",
    "Native <input type=file> asset upload/replace file picker in the split modal stack.",
  ],
  [
    "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
    "Inline compact filter/alt-text inputs tied to asset picker toolbar contract.",
  ],
  [
    "apps/admin-web/src/components/sites/SiteThemeTab.tsx",
    "Native <input type=color> browser color picker swatch paired with @docfabric/ui Input.",
  ],
  [
    "packages/kdoc-editor/src/react/KdocEditor.tsx",
    "Hidden <input type=file> for inline image/attachment uploads in ProseMirror editor.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/BorderPanel.tsx",
    "Native <input type=range> slider for block border opacity control.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/ColorPickerPanels.tsx",
    "Native <input type=range/text> inside custom HSV/alpha color picker popup.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/EditorPrimitives.tsx",
    "Self-contained embeddable Input primitive replacing @docfabric/ui for cross-framework and Shadow DOM compatibility.",
  ],
]);

const NATIVE_TEXTAREA_WHITELIST = new Map([
  [
    "apps/admin-web/src/components/assets/AssetManagementView.tsx",
    "Uncontrolled FormData <textarea name=defaultAltText> in asset metadata edit form.",
  ],
  [
    "apps/admin-web/src/components/assets/asset-parts/AssetManagementDialogs.tsx",
    "Uncontrolled FormData <textarea name=defaultAltText> in the split asset metadata edit dialog.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/EditorPrimitives.tsx",
    "Self-contained embeddable Textarea primitive replacing @docfabric/ui.",
  ],
]);

const NATIVE_TABLE_WHITELIST = new Map([
  [
    "apps/admin-web/src/components/patterns/TanStackDataTable.tsx",
    "Canonical FlexRender data table primitive.",
  ],
  [
    "apps/admin-web/src/components/api/ApiContractOperationsTab.tsx",
    "Read-only OpenAPI parameter/response specification tables.",
  ],
  [
    "apps/admin-web/src/components/api/ApiContractSchemasTab.tsx",
    "Read-only JSON Schema field specification table.",
  ],
  [
    "apps/admin-web/src/components/api/ApiContractSecurityTab.tsx",
    "Read-only security scheme specification table.",
  ],
  [
    "apps/admin-web/src/components/api/ApiDefinitionRevisionsTab.tsx",
    "Read-only API definition revision history table.",
  ],
  [
    "apps/admin-web/src/components/api/ImportRevisionDialog.tsx",
    "Read-only dry-run endpoint diff summary table.",
  ],
  [
    "apps/admin-web/src/components/sites/SiteAccessTab.tsx",
    "Read-only site access policy/token listing table.",
  ],
]);

const NATIVE_BUTTON_WHITELIST = new Map([
  [
    "apps/admin-web/src/components/api/ApiContractOperationsTab.tsx",
    "Semantic operation accordion/tag disclosure buttons.",
  ],
  [
    "apps/admin-web/src/components/api/ApiContractSchemasTab.tsx",
    "Semantic schema group/property tree disclosure buttons.",
  ],
  [
    "apps/admin-web/src/components/api/ApiContractSecurityTab.tsx",
    "Semantic security scheme disclosure button.",
  ],
  [
    "apps/admin-web/src/components/api/ApiDefinitionRevisionsTab.tsx",
    "Semantic diff group disclosure toggle.",
  ],
  [
    "apps/admin-web/src/components/assets/AssetManagementView.tsx",
    "Semantic folder treeitem, preview-card trigger, breadcrumb and inspector disclosure buttons.",
  ],
  [
    "apps/admin-web/src/components/assets/asset-parts/AssetManagementDialogs.tsx",
    "Semantic dialog action, preview trigger, breadcrumb and version disclosure buttons in the split modal stack.",
  ],
  [
    "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
    "Semantic asset grid tile selection button.",
  ],
  [
    "apps/admin-web/src/components/assets/AssetViewer.tsx",
    "Full-viewport lightbox backdrop dismiss button.",
  ],
  [
    "apps/admin-web/src/components/editor/RevisionReview.tsx",
    "Revision history sidebar selection button.",
  ],
  [
    "apps/admin-web/src/components/layout/OrgSidebar.tsx",
    "Sidebar organization navigation item button.",
  ],
  [
    "apps/admin-web/src/components/layout/OrgSwitcherPopover.tsx",
    "Organization switcher trigger/row button.",
  ],
  [
    "apps/admin-web/src/components/layout/ProjectSidebar.tsx",
    "Sidebar project navigation item and group disclosure button.",
  ],
  [
    "apps/admin-web/src/components/layout/ProjectSwitcherPopover.tsx",
    "Project switcher trigger/row button.",
  ],
  [
    "apps/admin-web/src/components/onboarding/OnboardingPanel.tsx",
    "Dismiss/skip banner inline trigger.",
  ],
  [
    "apps/admin-web/src/components/patterns/PageHeader.tsx",
    "Semantic underline tab navigation button.",
  ],
  [
    "apps/admin-web/src/components/sites/PreviewReader.tsx",
    "Collapsible preview navigation tree folder and parent-document disclosure toggles inside --preview-* canvas.",
  ],
  [
    "apps/admin-web/src/components/sites/PublicationBuildPanel.tsx",
    "Build warning diagnostics collapsible toggle.",
  ],
  [
    "apps/admin-web/src/components/sites/SitePublicationTab.tsx",
    "Publication diagnostics collapsible toggle.",
  ],
  [
    "apps/admin-web/src/components/sites/SiteThemeTab.tsx",
    "Visual template selection card buttons (delegated to SiteThemeTemplatePicker).",
  ],
  [
    "apps/admin-web/src/components/sites/site-theme-parts/SiteThemeTemplatePicker.tsx",
    "Visual template selection card buttons.",
  ],
  [
    "apps/admin-web/src/components/teams/TeamsHub.tsx",
    "Interactive team card trigger.",
  ],
  [
    "packages/kdoc-diff/src/react/KdocDiffView.tsx",
    "Self-contained embeddable Diff UI buttons (view switcher, stepper, outline, fullscreen, fold) replacing @docfabric/ui for zero-Tailwind/Shadow DOM portability.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/EditorPrimitives.tsx",
    "Self-contained embeddable Button, Switch, SelectTrigger, and DialogClose primitives replacing @docfabric/ui.",
  ],
  [
    "packages/kdoc-editor/src/react/KdocEditor.tsx",
    "Bubble font-size trigger uses a native button styled as the kdoc-ui select trigger; the dropdown panel and options keep the shared primitives.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/ImageLightbox.tsx",
    "Lightbox transparent click-to-close backdrop.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/TableGridPicker.tsx",
    "R×C table dimension matrix grid cells.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/LinkPreviewPopover.tsx",
    "Document-link preview popover: close disclosure and 查看原文 action inside the shared kdoc-ref chrome (non-React PM overlay, no @docfabric/ui Button).",
  ],
]);

const NATIVE_SVG_WHITELIST = new Map([
  [
    "packages/kdoc-editor/src/react/chrome/EditorIcon.tsx",
    "kdoc-editor package self-contained rich-text toolbar & node-view SVG glyphs.",
  ],
]);

const CONTENTEDITABLE_WHITELIST = new Map([
  [
    "apps/admin-web/src/components/layout/layoutPreferenceModel.ts",
    "Read-only keyboard target inspection (isContentEditable / [contenteditable]) to skip global Cmd/Ctrl+\\ shortcut while editing.",
  ],
  [
    "packages/kdoc-editor/src/core/extensions.ts",
    "Tiptap/ProseMirror editable document surface & non-editable atom wrappers.",
  ],
  [
    "packages/kdoc-editor/src/core/tableCommands.ts",
    "Read-only ProseMirror handlePaste target inspection ([contenteditable=true]) to yield nested NodeView inputs.",
  ],
  [
    "packages/kdoc-editor/src/core/trailingLine.ts",
    "ProseMirror trailing line plugin (contentEditable=false click-capture).",
  ],
  [
    "packages/kdoc-editor/src/core/imageNodeView.ts",
    "ProseMirror custom image block NodeView (contenteditable=false atom wrapper).",
  ],
  [
    "packages/kdoc-editor/src/core/taskItem.ts",
    "ProseMirror task-item checkbox wrapper (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/sectionNodeView.ts",
    "ProseMirror section NodeView host header/footer chrome slots (contenteditable=false to isolate buttons from caret).",
  ],
  [
    "packages/kdoc-editor/src/core/attachmentNodeView.ts",
    "ProseMirror custom attachment block NodeView (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/kdocRefNodeViews.ts",
    "ProseMirror inline doc-link / cross-site / snippet-ref NodeViews (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/tabsNodeView.ts",
    "ProseMirror tabs NodeView tab bar (contenteditable=false; panels stay editable).",
  ],
  [
    "packages/kdoc-editor/src/core/columnsNodeView.ts",
    "ProseMirror columns NodeView resizer overlay (contenteditable=false; columns stay editable).",
  ],
  [
    "packages/kdoc-editor/src/core/detailsNodeView.ts",
    "ProseMirror details NodeView summary (contenteditable=false; body stays editable).",
  ],
  [
    "packages/kdoc-editor/src/core/calloutNodeView.ts",
    "ProseMirror callout NodeView title (contenteditable=false; body stays editable).",
  ],
  [
    "packages/kdoc-editor/src/core/mathNodeView.ts",
    "ProseMirror mathBlock & inlineMath NodeViews (contenteditable=false; KaTeX render + controlled source editor).",
  ],
  [
    "packages/kdoc-editor/src/core/mermaidNodeView.ts",
    "ProseMirror mermaidBlock NodeView (contenteditable=false; SVG diagram render + controlled source editor).",
  ],
  [
    "packages/kdoc-editor/src/core/drawingNodeView.ts",
    "ProseMirror drawingBlock NodeView (contenteditable=false; isolated <img> SVG card + action toolbar).",
  ],
  [
    "packages/kdoc-editor/src/core/codeBlockNodeView.ts",
    "ProseMirror codeBlock NodeView header bar (contenteditable=false; code contentDOM stays editable).",
  ],
  [
    "packages/kdoc-editor/src/core/aiAuthoring.ts",
    "ProseMirror live AI stream widget decoration (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/imageImport.ts",
    "ProseMirror background external image import widget decoration (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/headingNumbering.ts",
    "ProseMirror heading numbering clickable badge widget decoration (contenteditable=false).",
  ],
  [
    "packages/kdoc-editor/src/core/listNumbering.ts",
    "ProseMirror ordered list clickable marker widget decoration (contenteditable=false).",
  ],
  [
    "packages/kdoc-diff/src/core/keyboardGuards.ts",
    "Read-only keyboard target inspection (isContentEditable / [contenteditable]) shared by React and Vanilla diff adapters to skip global j/k stepper shortcut while editing.",
  ],
  [
    "packages/kdoc-diff/src/react/KdocDiffView.tsx",
    "Read-only keyboard target inspection (isContentEditable / [contenteditable]) to skip global j/k stepper shortcut while editing.",
  ],
  [
    "packages/kdoc-diff/src/vanilla/index.ts",
    "Read-only keyboard target inspection ([contenteditable='true']) to skip global j/k stepper shortcut while editing.",
  ],
  [
    "packages/kdoc-diff/src/web-component/shadowCss.ts",
    "Auto-synced Shadow DOM CSS string mirroring [contenteditable=false] styling rules from kdoc-renderer/styles.css and kdoc-diff/styles.css.",
  ],
  [
    "packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx",
    "Backward-compatible thin re-export of @docfabric/kdoc-diff KdocDiffView.",
  ],
  [
    "packages/kdoc-editor/src/web-component/shadowCss.ts",
    "Auto-synced Shadow DOM CSS string mirroring [contenteditable=false] styling rules from kdoc-renderer/styles.css and core/styles.css.",
  ],
]);

function checkNativeTag(rel, text, regex, tagName, whitelist) {
  if (!regex.test(text)) return;
  if (!whitelist || !whitelist.has(rel)) {
    throw new Error(
      `${rel} uses native <${tagName}> without a documented entry in check-ui-boundaries.mjs.`,
    );
  }
}

for (const filePath of collectSources(srcRoot)) {
  const rel = relFromRepo(filePath);
  const text = readFileSync(filePath, "utf8");
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${rel} directly imports Radix/Base UI; consumers must import UI primitives from @docfabric/ui.`,
    );
  }
  if (
    tanstackImportPattern.test(text) &&
    rel !== "apps/admin-web/src/components/patterns/TanStackDataTable.tsx"
  ) {
    throw new Error(
      `${rel} directly imports @tanstack/react-table; use components/patterns/TanStackDataTable.tsx.`,
    );
  }
  if (clientRowModelPattern.test(text)) {
    throw new Error(
      `${rel} references client-side TanStack row models; server cursor pagination & sorting must stay server-side.`,
    );
  }
  if (legacyShimImportPattern.test(text)) {
    throw new Error(
      `${rel} imports a retired legacy UI compatibility shim or material-symbols; consume @docfabric/ui or components/patterns.`,
    );
  }
  if (editorDialogImportPattern.test(text)) {
    throw new Error(
      `${rel} references retired EditorDialog; use ModalDialog from components/patterns.`,
    );
  }
  if (legacyCssClassPattern.test(text)) {
    throw new Error(
      `${rel} uses a retired legacy CSS class (${text.match(legacyCssClassPattern)?.[0]}).`,
    );
  }
  for (const m of text.matchAll(
    /<ConsoleIcon\b[^>]*\bname=["']([^"']+)["']/g,
  )) {
    if (!iconKeys.has(m[1])) {
      throw new Error(
        `${rel} passes unmapped ConsoleIcon name="${m[1]}"; add it to packages/ui/src/components/icon.tsx ICON_MAP.`,
      );
    }
  }

  if (rel.endsWith(".tsx")) {
    checkNativeTag(rel, text, /<select(?=[\s>])/, "select", null);
    checkNativeTag(rel, text, /<svg(?=[\s>])/, "svg", NATIVE_SVG_WHITELIST);
    checkNativeTag(
      rel,
      text,
      /<input(?=[\s>])/,
      "input",
      NATIVE_INPUT_WHITELIST,
    );
    checkNativeTag(
      rel,
      text,
      /<textarea(?=[\s>])/,
      "textarea",
      NATIVE_TEXTAREA_WHITELIST,
    );
    checkNativeTag(
      rel,
      text,
      /<table(?=[\s>])/,
      "table",
      NATIVE_TABLE_WHITELIST,
    );
    checkNativeTag(
      rel,
      text,
      /<button(?=[\s>])/,
      "button",
      NATIVE_BUTTON_WHITELIST,
    );
  }
  if (/contenteditable/i.test(text) && !CONTENTEDITABLE_WHITELIST.has(rel)) {
    throw new Error(
      `${rel} contains unexpected contenteditable; document/justify or keep inside kdoc-editor core.`,
    );
  }
}

for (const filePath of collectSources(kdocSrcRoot)) {
  const rel = relFromRepo(filePath);
  const text = readFileSync(filePath, "utf8");
  if (/material-symbols|\bindigo-\d+/.test(text)) {
    throw new Error(
      `${rel} uses retired indigo-* or material-symbols styles; use semantic tokens.`,
    );
  }
  if (/from\s+["']@docfabric\/ui(?:\/[^"']*)?["']/.test(text)) {
    throw new Error(
      `${rel} imports @docfabric/ui; embeddable kdoc-editor must use self-contained EditorPrimitives.`,
    );
  }
  if (/from\s+["'][^"']*apps\/admin-web/.test(text)) {
    throw new Error(
      `${rel} imports from apps/admin-web; kdoc-editor must stay decoupled from admin-web.`,
    );
  }
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${rel} directly imports Radix/Base UI; embeddable kdoc-editor must stay self-contained.`,
    );
  }
  if (
    rel !== "packages/kdoc-editor/src/react/KdocEditor.tsx" &&
    rel !== "packages/kdoc-editor/src/react/chrome/EditorDialog.tsx" &&
    /\bEditorDialog\b/.test(text)
  ) {
    throw new Error(
      `${rel} references internal EditorDialog outside KdocEditor.`,
    );
  }
  if (rel.endsWith(".tsx")) {
    checkNativeTag(rel, text, /<select(?=[\s>])/, "select", null);
    checkNativeTag(rel, text, /<svg(?=[\s>])/, "svg", NATIVE_SVG_WHITELIST);
    checkNativeTag(
      rel,
      text,
      /<input(?=[\s>])/,
      "input",
      NATIVE_INPUT_WHITELIST,
    );
    checkNativeTag(
      rel,
      text,
      /<textarea(?=[\s>])/,
      "textarea",
      NATIVE_TEXTAREA_WHITELIST,
    );
    checkNativeTag(rel, text, /<table(?=[\s>])/, "table", null);
    checkNativeTag(
      rel,
      text,
      /<button(?=[\s>])/,
      "button",
      NATIVE_BUTTON_WHITELIST,
    );
  }
  if (/contenteditable/i.test(text) && !CONTENTEDITABLE_WHITELIST.has(rel)) {
    throw new Error(
      `${rel} uses contenteditable without whitelist justification in check-ui-boundaries.mjs.`,
    );
  }
}

for (const filePath of collectSources(kdocDiffSrcRoot)) {
  const rel = relFromRepo(filePath);
  const text = readFileSync(filePath, "utf8");
  if (/material-symbols|\bindigo-\d+/.test(text)) {
    throw new Error(
      `${rel} uses retired indigo-* or material-symbols styles; use semantic tokens.`,
    );
  }
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${rel} directly imports Radix/Base UI; @docfabric/kdoc-diff must stay self-contained.`,
    );
  }
  if (
    /from\s+["'](?:@docfabric\/ui(?:\/[^"']*)?|@tiptap\/react|@tiptap\/pm(?:\/[^"']*)?)["']/.test(
      text,
    )
  ) {
    throw new Error(
      `${rel} imports forbidden UI or Tiptap runtime dependency inside standalone @docfabric/kdoc-diff.`,
    );
  }
  if (
    /from\s+["'][^"']*apps\/admin-web/.test(text) ||
    /\bwindow\.location\b/.test(text)
  ) {
    throw new Error(
      `${rel} references apps/admin-web or window.location inside standalone @docfabric/kdoc-diff.`,
    );
  }
  if (rel.endsWith(".tsx")) {
    checkNativeTag(rel, text, /<select(?=[\s>])/, "select", null);
    checkNativeTag(rel, text, /<svg(?=[\s>])/, "svg", NATIVE_SVG_WHITELIST);
    checkNativeTag(
      rel,
      text,
      /<input(?=[\s>])/,
      "input",
      NATIVE_INPUT_WHITELIST,
    );
    checkNativeTag(
      rel,
      text,
      /<textarea(?=[\s>])/,
      "textarea",
      NATIVE_TEXTAREA_WHITELIST,
    );
    checkNativeTag(rel, text, /<table(?=[\s>])/, "table", null);
    checkNativeTag(
      rel,
      text,
      /<button(?=[\s>])/,
      "button",
      NATIVE_BUTTON_WHITELIST,
    );
  }
  if (/contenteditable/i.test(text) && !CONTENTEDITABLE_WHITELIST.has(rel)) {
    throw new Error(
      `${rel} uses contenteditable without whitelist justification in check-ui-boundaries.mjs.`,
    );
  }
}

// Verify kdoc-editor react barrel does not re-export EditorDialog
const kdocReactBarrel = readFileSync(
  join(kdocSrcRoot, "react/index.ts"),
  "utf8",
);
if (/EditorDialog/.test(kdocReactBarrel)) {
  throw new Error(
    "packages/kdoc-editor/src/react/index.ts must not re-export retired EditorDialog.",
  );
}

// 7. CSS & dark-mode override guardrails (index.css + kdoc-editor/core/styles.css)
const adminCss = readFileSync(join(srcRoot, "index.css"), "utf8");
for (const forbiddenCss of [
  /--color-brand-/,
  /--color-indigo-/,
  /--color-slate-/,
  /\.material-symbols-outlined/,
  /\.console-button\b/,
  /\.console-input\b/,
  /\.console-nav-label\b/,
  /\.console-nav-item\b/,
  /\.console-panel\b/,
  /\.console-page-title\b/,
  /\.editor-action\b/,
  /\.editor-primary\b/,
  /\.editor-action-select\b/,
  /:root\[data-console-appearance="dark"\]/,
]) {
  if (forbiddenCss.test(adminCss)) {
    throw new Error(
      `apps/admin-web/src/index.css still contains retired rule matching ${forbiddenCss}.`,
    );
  }
}

const kdocCss = readFileSync(join(kdocSrcRoot, "core/styles.css"), "utf8");
for (const forbiddenKdocCss of [
  /\.editor-action\b/,
  /\.editor-primary\b/,
  /\.editor-input\b/,
  /\.editor-dialog::backdrop\b/,
  /\.editor-comparison-dialog\b/,
]) {
  if (forbiddenKdocCss.test(kdocCss)) {
    throw new Error(
      `packages/kdoc-editor/src/core/styles.css still contains retired rule matching ${forbiddenKdocCss}.`,
    );
  }
}

console.log(
  `admin-web UI boundary check passed (${activeTsxFiles.length} TSX files verified in inventory).`,
);
