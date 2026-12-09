export interface SourceHygieneAnalysis {
  relPath: string;
  transitionAllLines: number[];
  consoleLegacyClassLines: number[];
  hasReducedMotionRule: boolean;
  listPageLegacySlots: Array<{ line: number; prop: "summary" | "toolbar" }>;
  sectionNestedCards: Array<{ line: number }>;
}

export interface HygieneViolation {
  rule: string;
  file: string;
  lines: number[];
  message: string;
}

export interface UiHygieneScanResult {
  ok: boolean;
  violations: HygieneViolation[];
  baseline: {
    uiPackageTransitionAllCount: number;
    uiReducedMotionPresent: boolean;
    adminTransitionAllFiles: Array<{ file: string; lines: number[] }>;
    adminListPageLegacySlotFiles: Array<{
      file: string;
      slots: Array<{ line: number; prop: "summary" | "toolbar" }>;
    }>;
    adminConsoleLegacyClassFiles: Array<{ file: string; lines: number[] }>;
    adminSectionNestedCardFiles: Array<{ file: string; lines: number[] }>;
  };
}

export function analyzeSourceHygiene(
  relPath: string,
  source: string,
): SourceHygieneAnalysis;

export function scanUiHygiene(options?: {
  repoRoot?: string;
  allowlists?: {
    listPageLegacySlots?: Set<string>;
    adminTransitionAll?: Set<string>;
    consoleLegacyClass?: Set<string>;
    sectionNestedCard?: Set<string>;
  };
}): UiHygieneScanResult;
