// Shared pure-logic 3-Way / 2-Way conflict merge helper built on @jacktea/kdoc-diff.
// Kept free of React/DOM so unit tests run directly under Node --experimental-strip-types.

import {
  buildKdocDocumentDiff,
  buildKdocThreeWayDiff,
  mergeKdocDiff,
  mergeKdocThreeWay,
  normalizeDiffInput,
  type KdocDiffMergeDecisions,
  type KdocDiffSideInput,
  type KdocDocumentDiffResult,
  type KdocThreeWayDiffResult,
  type KdocThreeWayMergeDecisions,
} from "@jacktea/kdoc-diff";
import type { KDocDocument } from "@jacktea/kdoc-tiptap";

export type ConflictMergeMode = "three-way" | "two-way" | "review";

export type ConflictMetadataChoice = "local" | "server" | "base";

export interface ConflictMetadataField {
  key: string;
  label: string;
  baseValue?: string;
  localValue: string;
  serverValue: string;
  formatValue?: (value: string) => string;
}

export interface EvaluatedMetadataField {
  field: ConflictMetadataField;
  status: "unchanged" | "converged" | "auto-local" | "auto-server" | "conflict";
  autoChoice: ConflictMetadataChoice;
  autoValue: string;
  resolvedChoice: ConflictMetadataChoice | null;
  resolvedValue: string | null;
}

export interface EvaluatedMetadataResult {
  items: EvaluatedMetadataField[];
  resolved: Record<string, string>;
  unresolvedKeys: string[];
  autoMergedCount: number;
  conflictCount: number;
  hasVisibleChange: boolean;
}

export interface ConflictMergeOutput {
  body: KDocDocument;
  metadata: Record<string, string>;
}

export interface ConflictBodyAnalysis {
  mode: "three-way" | "two-way";
  threeWayDiff: KdocThreeWayDiffResult | null;
  twoWayDiff: KdocDocumentDiffResult;
  changedAnchorIds: string[];
  conflictAnchorIds: string[];
  autoMergedCount: number;
  convergedCount: number;
}

const AUDIENCE_LABELS: Record<string, string> = {
  Public: "Public（公开）",
  Customer: "Customer（客户）",
  Partner: "Partner（合作伙伴）",
  Internal: "Internal（仅内部）",
  Private: "Private（私有）",
};

export function formatAudienceLabel(value: string): string {
  return AUDIENCE_LABELS[value] ?? value;
}

export function isKdocDocument(value: unknown): value is KDocDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    obj.schema === "kdoc" &&
    obj.version === 1 &&
    obj.type === "document" &&
    Array.isArray(obj.content)
  );
}

export function evaluateMetadataFields(
  fields: readonly ConflictMetadataField[],
  decisions: Readonly<Record<string, ConflictMetadataChoice>>,
  hasBase: boolean,
): EvaluatedMetadataResult {
  const items: EvaluatedMetadataField[] = [];
  const resolved: Record<string, string> = {};
  const unresolvedKeys: string[] = [];
  let autoMergedCount = 0;
  let conflictCount = 0;
  let hasVisibleChange = false;

  for (const field of fields) {
    const canThreeWay = hasBase && field.baseValue !== undefined;
    if (canThreeWay) {
      const baseValue = field.baseValue as string;
      if (field.localValue === field.serverValue) {
        const converged = field.localValue !== baseValue;
        if (converged) {
          hasVisibleChange = true;
          autoMergedCount += 1;
        }
        items.push({
          field,
          status: converged ? "converged" : "unchanged",
          autoChoice: "local",
          autoValue: field.localValue,
          resolvedChoice: "local",
          resolvedValue: field.localValue,
        });
        resolved[field.key] = field.localValue;
        continue;
      }
      if (field.localValue === baseValue && field.serverValue !== baseValue) {
        hasVisibleChange = true;
        autoMergedCount += 1;
        items.push({
          field,
          status: "auto-server",
          autoChoice: "server",
          autoValue: field.serverValue,
          resolvedChoice: "server",
          resolvedValue: field.serverValue,
        });
        resolved[field.key] = field.serverValue;
        continue;
      }
      if (field.localValue !== baseValue && field.serverValue === baseValue) {
        hasVisibleChange = true;
        autoMergedCount += 1;
        items.push({
          field,
          status: "auto-local",
          autoChoice: "local",
          autoValue: field.localValue,
          resolvedChoice: "local",
          resolvedValue: field.localValue,
        });
        resolved[field.key] = field.localValue;
        continue;
      }
      hasVisibleChange = true;
      conflictCount += 1;
      const picked = decisions[field.key] ?? null;
      const resolvedValue =
        picked === "local"
          ? field.localValue
          : picked === "server"
            ? field.serverValue
            : picked === "base"
              ? baseValue
              : null;
      if (picked && resolvedValue !== null) {
        resolved[field.key] = resolvedValue;
      } else {
        unresolvedKeys.push(field.key);
      }
      items.push({
        field,
        status: "conflict",
        autoChoice: "local",
        autoValue: field.localValue,
        resolvedChoice: picked,
        resolvedValue,
      });
      continue;
    }

    // Two-way metadata evaluation (no common ancestor).
    if (field.localValue === field.serverValue) {
      items.push({
        field,
        status: "unchanged",
        autoChoice: "local",
        autoValue: field.localValue,
        resolvedChoice: "local",
        resolvedValue: field.localValue,
      });
      resolved[field.key] = field.localValue;
      continue;
    }
    hasVisibleChange = true;
    conflictCount += 1;
    const rawPicked = decisions[field.key] ?? null;
    const picked =
      rawPicked === "local" || rawPicked === "server" ? rawPicked : null;
    const resolvedValue =
      picked === "local"
        ? field.localValue
        : picked === "server"
          ? field.serverValue
          : null;
    if (picked && resolvedValue !== null) {
      resolved[field.key] = resolvedValue;
    } else {
      unresolvedKeys.push(field.key);
    }
    items.push({
      field,
      status: "conflict",
      autoChoice: "local",
      autoValue: field.localValue,
      resolvedChoice: picked,
      resolvedValue,
    });
  }

  return {
    items,
    resolved,
    unresolvedKeys,
    autoMergedCount,
    conflictCount,
    hasVisibleChange,
  };
}

export function analyzeConflictBodyMerge(params: {
  baseBody?: unknown;
  localBody: unknown;
  serverBody: unknown;
  localLabel?: string;
  serverLabel?: string;
  baseLabel?: string;
}): ConflictBodyAnalysis | null {
  if (!isKdocDocument(params.localBody) || !isKdocDocument(params.serverBody)) {
    return null;
  }
  const localLabel = params.localLabel ?? "当前草稿";
  const serverLabel = params.serverLabel ?? "服务器最新草稿";
  const baseLabel = params.baseLabel ?? "共同基线";

  const leftInput: KdocDiffSideInput = {
    label: localLabel,
    format: "kdoc",
    content: params.localBody,
  };
  const rightInput: KdocDiffSideInput = {
    label: serverLabel,
    format: "kdoc",
    content: params.serverBody,
  };

  if (isKdocDocument(params.baseBody)) {
    const baseInput: KdocDiffSideInput = {
      label: baseLabel,
      format: "kdoc",
      content: params.baseBody,
    };
    const threeWayDiff = buildKdocThreeWayDiff(
      baseInput,
      leftInput,
      rightInput,
      { enableSimilarityMatch: true },
    );
    const changedAnchorIds = threeWayDiff.twoWayDiff.blocks
      .filter((blk) => blk.status !== "unchanged")
      .map((blk) => blk.anchorId);
    return {
      mode: "three-way",
      threeWayDiff,
      twoWayDiff: threeWayDiff.twoWayDiff,
      changedAnchorIds,
      conflictAnchorIds: threeWayDiff.conflictAnchorIds,
      autoMergedCount: threeWayDiff.stats.autoMerged,
      convergedCount: threeWayDiff.stats.converged,
    };
  }

  const normLeft = normalizeDiffInput(leftInput, { side: "left" });
  const normRight = normalizeDiffInput(rightInput, { side: "right" });
  const twoWayDiff = buildKdocDocumentDiff(normLeft.blocks, normRight.blocks, {
    enableSimilarityMatch: true,
  });
  const changedAnchorIds = twoWayDiff.blocks
    .filter((blk) => blk.status !== "unchanged")
    .map((blk) => blk.anchorId);
  return {
    mode: "two-way",
    threeWayDiff: null,
    twoWayDiff,
    changedAnchorIds,
    conflictAnchorIds: changedAnchorIds,
    autoMergedCount: 0,
    convergedCount: 0,
  };
}

export function countUnresolvedBodyDecisions(
  analysis: ConflictBodyAnalysis,
  threeWayDecisions: KdocThreeWayMergeDecisions,
  twoWayDecisions: KdocDiffMergeDecisions,
): number {
  if (analysis.mode === "three-way") {
    let unresolved = 0;
    for (const anchorId of analysis.conflictAnchorIds) {
      if (!threeWayDecisions[anchorId]) unresolved += 1;
    }
    return unresolved;
  }
  let unresolved = 0;
  for (const anchorId of analysis.changedAnchorIds) {
    if (!twoWayDecisions[anchorId]) unresolved += 1;
  }
  return unresolved;
}

export function buildMergedKdocBody(params: {
  analysis: ConflictBodyAnalysis;
  baseBody?: unknown;
  localBody: KDocDocument;
  serverBody: KDocDocument;
  threeWayDecisions: KdocThreeWayMergeDecisions;
  twoWayDecisions: KdocDiffMergeDecisions;
  localLabel?: string;
  serverLabel?: string;
  baseLabel?: string;
}): { ok: true; document: KDocDocument } | { ok: false; error: string } {
  const localLabel = params.localLabel ?? "当前草稿";
  const serverLabel = params.serverLabel ?? "服务器最新草稿";
  const baseLabel = params.baseLabel ?? "共同基线";

  const leftInput: KdocDiffSideInput = {
    label: localLabel,
    format: "kdoc",
    content: params.localBody,
  };
  const rightInput: KdocDiffSideInput = {
    label: serverLabel,
    format: "kdoc",
    content: params.serverBody,
  };

  try {
    if (
      params.analysis.mode === "three-way" &&
      params.analysis.threeWayDiff &&
      isKdocDocument(params.baseBody)
    ) {
      const baseInput: KdocDiffSideInput = {
        label: baseLabel,
        format: "kdoc",
        content: params.baseBody,
      };
      const merged = mergeKdocThreeWay(
        baseInput,
        leftInput,
        rightInput,
        params.analysis.threeWayDiff,
        params.threeWayDecisions,
        { unresolvedConflictPolicy: "throw" },
      );
      return { ok: true, document: merged };
    }
    const merged = mergeKdocDiff(
      leftInput,
      rightInput,
      params.analysis.twoWayDiff,
      params.twoWayDecisions,
    );
    return { ok: true, document: merged };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "合并结果校验失败",
    };
  }
}
