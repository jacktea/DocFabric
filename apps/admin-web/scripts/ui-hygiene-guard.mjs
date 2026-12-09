import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(scriptDir, "../../..");

/**
 * Phase 0 ratchet allowlists for existing admin-web transition debt.
 * Any file outside these sets introducing legacy patterns fails immediately;
 * P2-T139..P2-T143 progressively shrink these lists to empty.
 */
export const LEGACY_LIST_PAGE_SLOT_ALLOWLIST = new Set([
  "apps/admin-web/src/components/api/ApiDefinitionManagementView.tsx",
  "apps/admin-web/src/components/dev/ShowcasePatternsSection.tsx",
  "apps/admin-web/src/components/documents/DocumentManagementView.tsx",
  "apps/admin-web/src/components/faqs/FaqManagementView.tsx",
  "apps/admin-web/src/components/organizations/OrganizationSiteRuntimesView.tsx",
  "apps/admin-web/src/components/search/ProjectSearchView.tsx",
  "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  "apps/admin-web/src/components/snippets/SnippetManagementView.tsx",
]);

export const LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST = new Set([
  "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
  "apps/admin-web/src/components/sites/SiteThemeTab.tsx",
  "apps/admin-web/src/components/spaces/SpaceListView.tsx",
  "apps/admin-web/src/components/spaces/SpaceOverviewTab.tsx",
]);

export const LEGACY_CONSOLE_CLASS_ALLOWLIST = new Set([
  "apps/admin-web/src/components/analytics/AnalyticsDashboardView.tsx",
  "apps/admin-web/src/components/analytics/AnalyticsTrend.tsx",
  "apps/admin-web/src/components/assets/AssetManagementView.tsx",
  "apps/admin-web/src/components/governance/GovernanceDashboardView.tsx",
  "apps/admin-web/src/components/overview/ProjectOverviewView.tsx",
  "apps/admin-web/src/components/settings/ProjectSettingsView.tsx",
  "apps/admin-web/src/components/spaces/SpaceListView.tsx",
  "apps/admin-web/src/components/spaces/SpaceSettingsTab.tsx",
]);

export const LEGACY_SECTION_NESTED_CARD_ALLOWLIST = new Set([
  "apps/admin-web/src/components/ai/AiUsageSummaryCard.tsx",
]);

function collectFiles(dir, exts) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "tests" ||
      entry.name === "node_modules" ||
      entry.name === "dist"
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function getLineNumbers(source, pattern) {
  const lines = source.split(/\r?\n/);
  const matched = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(lines[i])) {
      matched.push(i + 1);
    }
  }
  return matched;
}

function getJsxTagName(node) {
  if (ts.isJsxElement(node)) {
    return node.openingElement.tagName.getText();
  }
  if (ts.isJsxSelfClosingElement(node)) {
    return node.tagName.getText();
  }
  return null;
}

function getJsxAttributes(node) {
  if (ts.isJsxElement(node)) {
    return node.openingElement.attributes.properties;
  }
  if (ts.isJsxSelfClosingElement(node)) {
    return node.attributes.properties;
  }
  return [];
}

/**
 * Pure AST + pattern analyzer for a single source file (used by CLI and unit tests).
 */
export function analyzeSourceHygiene(relPath, source) {
  const transitionAllLines = getLineNumbers(source, /\btransition-all\b/);
  const consoleLegacyClassLines = getLineNumbers(
    source,
    /\b(?:console-panel|console-page-title)\b/,
  );
  const hasReducedMotionRule =
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(source);

  const listPageLegacySlots = [];
  const sectionNestedCards = [];

  if (/\.(?:ts|tsx)$/.test(relPath)) {
    const scriptKind = relPath.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(
      relPath,
      source,
      ts.ScriptTarget.Latest,
      true,
      scriptKind,
    );

    function visit(node, insideSection) {
      const tag = getJsxTagName(node);
      if (tag === "ListPage") {
        for (const prop of getJsxAttributes(node)) {
          if (ts.isJsxAttribute(prop)) {
            const propName = prop.name.getText(sf);
            if (propName === "summary" || propName === "toolbar") {
              const { line } = sf.getLineAndCharacterOfPosition(
                prop.getStart(sf),
              );
              listPageLegacySlots.push({ line: line + 1, prop: propName });
            }
          }
        }
      }

      if (insideSection && tag === "Card") {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        sectionNestedCards.push({ line: line + 1 });
      }

      const nextInsideSection = insideSection || tag === "Section";
      ts.forEachChild(node, (child) => visit(child, nextInsideSection));
    }

    visit(sf, false);
  }

  return {
    relPath,
    transitionAllLines,
    consoleLegacyClassLines,
    hasReducedMotionRule,
    listPageLegacySlots,
    sectionNestedCards,
  };
}

/**
 * Scans packages/ui and apps/admin-web against Phase 0 hygiene rules and
 * legacy ratchet allowlists. Returns `{ ok, violations, baseline }`.
 */
export function scanUiHygiene({
  repoRoot = DEFAULT_REPO_ROOT,
  allowlists = {},
} = {}) {
  const listPageAllowlist =
    allowlists.listPageLegacySlots ?? LEGACY_LIST_PAGE_SLOT_ALLOWLIST;
  const adminTransitionAllowlist =
    allowlists.adminTransitionAll ?? LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST;
  const consoleClassAllowlist =
    allowlists.consoleLegacyClass ?? LEGACY_CONSOLE_CLASS_ALLOWLIST;
  const sectionCardAllowlist =
    allowlists.sectionNestedCard ?? LEGACY_SECTION_NESTED_CARD_ALLOWLIST;

  const violations = [];
  const baseline = {
    uiPackageTransitionAllCount: 0,
    uiReducedMotionPresent: false,
    adminTransitionAllFiles: [],
    adminListPageLegacySlotFiles: [],
    adminConsoleLegacyClassFiles: [],
    adminSectionNestedCardFiles: [],
  };

  // 1. @docfabric/ui: 0 tolerance for transition-all + reduced motion rule required
  const uiSrcRoot = join(repoRoot, "packages/ui/src");
  for (const absPath of collectFiles(uiSrcRoot, /\.(?:ts|tsx|css)$/)) {
    const relPath = relative(repoRoot, absPath).replace(/\\/g, "/");
    const source = readFileSync(absPath, "utf8");
    const report = analyzeSourceHygiene(relPath, source);
    if (report.transitionAllLines.length > 0) {
      baseline.uiPackageTransitionAllCount += report.transitionAllLines.length;
      violations.push({
        rule: "ui-no-transition-all",
        file: relPath,
        lines: report.transitionAllLines,
        message: `${relPath} contains transition-all (packages/ui must be 0).`,
      });
    }
    if (relPath === "packages/ui/src/styles/tokens.css") {
      baseline.uiReducedMotionPresent = report.hasReducedMotionRule;
      if (!report.hasReducedMotionRule) {
        violations.push({
          rule: "ui-reduced-motion",
          file: relPath,
          lines: [1],
          message: `${relPath} is missing @media (prefers-reduced-motion: reduce).`,
        });
      }
    }
  }

  // 2. apps/admin-web/src: ratchet allowlists prevent any new regressions
  const adminSrcRoot = join(repoRoot, "apps/admin-web/src");
  for (const absPath of collectFiles(adminSrcRoot, /\.(?:ts|tsx|css)$/)) {
    const relPath = relative(repoRoot, absPath).replace(/\\/g, "/");
    const source = readFileSync(absPath, "utf8");
    const report = analyzeSourceHygiene(relPath, source);

    if (report.transitionAllLines.length > 0) {
      baseline.adminTransitionAllFiles.push({
        file: relPath,
        lines: report.transitionAllLines,
      });
      if (!adminTransitionAllowlist.has(relPath)) {
        violations.push({
          rule: "admin-no-new-transition-all",
          file: relPath,
          lines: report.transitionAllLines,
          message: `${relPath} introduces forbidden transition-all outside Phase 0 transition allowlist.`,
        });
      }
    }

    if (report.listPageLegacySlots.length > 0) {
      baseline.adminListPageLegacySlotFiles.push({
        file: relPath,
        slots: report.listPageLegacySlots,
      });
      if (!listPageAllowlist.has(relPath)) {
        violations.push({
          rule: "no-new-listpage-legacy-slots",
          file: relPath,
          lines: report.listPageLegacySlots.map((item) => item.line),
          message: `${relPath} adds deprecated <ListPage summary|toolbar> usage; use summaryBar/viewTabs/filterToolbar.`,
        });
      }
    }

    if (
      relPath.startsWith("apps/admin-web/src/components/") &&
      report.consoleLegacyClassLines.length > 0
    ) {
      baseline.adminConsoleLegacyClassFiles.push({
        file: relPath,
        lines: report.consoleLegacyClassLines,
      });
      if (!consoleClassAllowlist.has(relPath)) {
        violations.push({
          rule: "no-new-console-legacy-class",
          file: relPath,
          lines: report.consoleLegacyClassLines,
          message: `${relPath} adds deprecated .console-panel/.console-page-title class.`,
        });
      }
    }

    if (report.sectionNestedCards.length > 0) {
      baseline.adminSectionNestedCardFiles.push({
        file: relPath,
        lines: report.sectionNestedCards.map((item) => item.line),
      });
      if (!sectionCardAllowlist.has(relPath)) {
        violations.push({
          rule: "no-new-section-nested-card",
          file: relPath,
          lines: report.sectionNestedCards.map((item) => item.line),
          message: `${relPath} directly nests <Card> inside <Section>.`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    baseline,
  };
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const jsonFlag = process.argv.includes("--json");
  const result = scanUiHygiene();
  if (jsonFlag) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      [
        `ui-hygiene-guard: ok=${result.ok}`,
        `  packages/ui transition-all: ${result.baseline.uiPackageTransitionAllCount}`,
        `  packages/ui prefers-reduced-motion: ${result.baseline.uiReducedMotionPresent}`,
        `  admin-web transition-all files (ratchet): ${result.baseline.adminTransitionAllFiles.length}`,
        `  admin-web legacy ListPage slot files (ratchet): ${result.baseline.adminListPageLegacySlotFiles.length}`,
        `  admin-web legacy .console-* files (ratchet): ${result.baseline.adminConsoleLegacyClassFiles.length}`,
        `  admin-web direct <Section><Card> files (ratchet): ${result.baseline.adminSectionNestedCardFiles.length}`,
      ].join("\n"),
    );
    if (!result.ok) {
      for (const violation of result.violations) {
        console.error(
          `VIOLATION [${violation.rule}] ${violation.file}:${violation.lines.join(",")} - ${violation.message}`,
        );
      }
    }
  }
  if (!result.ok) {
    process.exitCode = 1;
  }
}
