import fs from "node:fs";
import path from "node:path";

/**
 * P8-T024: DocumentEditor is split into `document-editor-parts/` modules.
 * Source-text contract tests read the main file plus every split module so the
 * original assertions keep their intent instead of being weakened.
 */
const PARTS_BY_MAIN: Record<string, string> = {
  "DocumentEditor.tsx": "document-editor-parts",
  "OrganizationNotificationsView.tsx": "notification-parts",
  "SiteThemeTab.tsx": "site-theme-parts",
  "MembersPermissionsView.tsx": "members-permissions-parts",
  "AssetManagementView.tsx": "asset-parts",
  "FaqEditorView.tsx": "faq-parts",
};

export function documentEditorSources(mainPath: string): string[] {
  const sources = [fs.readFileSync(mainPath, "utf8")];
  const partsDirName = PARTS_BY_MAIN[path.basename(mainPath)];
  if (!partsDirName) return sources;
  const partsDir = path.join(path.dirname(mainPath), partsDirName);
  if (!fs.existsSync(partsDir)) return sources;
  for (const entry of fs.readdirSync(partsDir).sort()) {
    if (!/\.(?:ts|tsx)$/.test(entry)) continue;
    sources.push(fs.readFileSync(path.join(partsDir, entry), "utf8"));
  }
  return sources;
}

export function documentEditorSource(mainPath: string): string {
  return documentEditorSources(mainPath).join("\n");
}
