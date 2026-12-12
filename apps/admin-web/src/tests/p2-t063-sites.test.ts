import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

const P2_T063_MIGRATED_FILES = [
  "components/sites/PreviewReader.tsx",
  "components/sites/PublicationActivationPanel.tsx",
  "components/sites/PublicationBuildPanel.tsx",
  "components/sites/PublicationHistoryPanel.tsx",
  "components/sites/PublicationReferenceDiagnostics.tsx",
  "components/sites/SiteAccessTab.tsx",
  "components/sites/SiteManagementView.tsx",
  "components/sites/SiteNavigationTab.tsx",
  "components/sites/SitePreviewTab.tsx",
  "components/sites/SitePublicationTab.tsx",
  "components/sites/SiteSourcesTab.tsx",
  "components/sites/SiteThemeTab.tsx",
];

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

test("P2-T063: migrated site surfaces eliminate legacy UI shims, window.confirm and hardcoded console palette classes", () => {
  const legacyShimPattern =
    /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|theme\/(?:ThemeProvider|consoleThemes))/;
  const legacyCssPattern =
    /\b(?:console-panel|console-button|console-input|console-nav-item|console-sidebar|console-count|console-muted|console-management-header|console-page-title|console-section-title|console-management-table|bg-slate-|text-slate-|border-slate-|bg-brand-|text-brand-|border-brand-|bg-rose-|text-rose-|bg-emerald-|text-emerald-|bg-amber-|text-amber-|bg-violet-|indigo-\d+)\b/;

  for (const relPath of P2_T063_MIGRATED_FILES) {
    const src = readAdminSrc(relPath);
    assert.doesNotMatch(
      src,
      legacyShimPattern,
      `${relPath} must not import legacy UI/theme compatibility shims`,
    );
    assert.doesNotMatch(
      src,
      legacyCssPattern,
      `${relPath} must use @docfabric/ui semantic tokens instead of legacy console/slate/brand/rose/emerald/amber/indigo classes`,
    );
    assert.doesNotMatch(
      src,
      /\bwindow\.confirm\b/,
      `${relPath} must use ConfirmAction (AlertDialog) rather than window.confirm`,
    );
  }
});

test("P2-T063: exact Publication candidate, build/activate separation and rollback reuse are preserved", () => {
  const publication = readAdminSrc("components/sites/SitePublicationTab.tsx");
  // Exact snapshot is created through the official operation; the selected
  // Publication identity is the React key so a refresh cannot silently swap
  // the confirmed candidate.
  assert.match(publication, /client\.createPublication\(/);
  assert.match(
    publication,
    /key=\{`\$\{siteId\}:\$\{selected\.publicationId\}`\}/,
  );
  assert.match(publication, /生成不会激活/);

  const build = readAdminSrc("components/sites/PublicationBuildPanel.tsx");
  assert.match(build, /createActivationBuild\(/);
  // Auto-activation is decided before queueing and its idempotency key is
  // pinned to (retryOf, autoActivate) until the request settles.
  assert.match(build, /requestKey\.current\.autoActivate !== autoActivate/);
  assert.match(build, /autoActivate/);
  assert.match(build, /成功后等待激活/);

  const activation = readAdminSrc(
    "components/sites/PublicationActivationPanel.tsx",
  );
  assert.match(activation, /comparisonToken/);
  assert.match(activation, /client\.activate\(/);
  assert.match(activation, /当前线上指针由服务端原子保护/);

  const history = readAdminSrc("components/sites/PublicationHistoryPanel.tsx");
  assert.match(history, /client\.rollbackComparison\(/);
  assert.match(history, /client\.rollback\(/);
  assert.match(history, /回滚复用完整历史包，不重新构建/);
  assert.match(history, /policyChanged/);
});

test("P2-T063: risk confirmation, locale policy and stale candidate guards remain intact", () => {
  const access = readAdminSrc("components/sites/SiteAccessTab.tsx");
  assert.match(access, /coverageFromFlagged/);
  assert.match(access, /confirmAudienceRisk\(/);
  assert.match(access, /client\.save\(/);
  assert.doesNotMatch(access, /Phase 7/);
  assert.match(access, /该防线不能被跳过/);
  assert.match(access, /分类过滤元数据/);

  const management = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(management, /missingLocalePolicy/);
  assert.match(management, /hide|fallback/);
  assert.match(management, /当前发布版本保持不变/);
  assert.match(management, /停用线上服务/);
  assert.match(management, /ConfirmAction/);
  assert.doesNotMatch(management, /id="site-access-mode"/);

  const publication = readAdminSrc("components/sites/SitePublicationTab.tsx");
  assert.match(publication, /confirmAudienceRisk\(/);

  const preview = readAdminSrc("components/sites/SitePreviewTab.tsx");
  assert.match(preview, /preview\.stale/);
  assert.match(preview, /rejectedCandidate\.current/);
  assert.match(preview, /seq\.current/);
  assert.match(preview, /confirmAudienceRisk\(/);
  // Reader body rendering stays in the shared kdoc renderer; the preview shell
  // must not rewrite KDoc content.
  const reader = readAdminSrc("components/sites/PreviewReader.tsx");
  assert.match(reader, /renderKdocHtml/);
  assert.doesNotMatch(
    reader,
    /dangerouslySetInnerHTML=\{\{ __html: [^}]*\.body/,
  );
});

test("P2-T063: site theme preview isolation is explicit inline tokens, not console theme classes", () => {
  const theme = readAdminSrc("components/sites/SiteThemeTab.tsx");
  assert.match(theme, /background:\s*tokens\.pageBackground/);
  assert.match(theme, /color:\s*tokens\.bodyText/);
  assert.match(theme, /data-testid="theme-preview-desktop"/);
  assert.match(theme, /data-testid="theme-preview-mobile"/);
  // Inside the preview composition, colors come from site tokens only.
  const previewFunction = theme.slice(theme.indexOf("function ThemePreview"));
  assert.doesNotMatch(
    previewFunction,
    /\bbg-(?:surface|muted|accent|primary)\b/,
  );
  assert.doesNotMatch(
    previewFunction,
    /\btext-(?:foreground|muted-foreground|primary)\b/,
  );
});
