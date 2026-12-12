/**
 * P8-T003 project governance view model.
 *
 * The server owns the authoritative summary, filtering, sorting and cursor
 * semantics. These helpers are shared by the HTTP service, the offline fixture
 * and the unit tests so the fixture cannot drift from the visible contract
 * vocabulary. They never invent a governance marker: every value comes from the
 * ProjectGovernance schema.
 */
import type { components } from "@docfabric/core-client";
import type { DocumentHealth } from "./editorService.ts";

export type CoreProjectGovernance = components["schemas"]["ProjectGovernance"];
export type CoreGovernanceDocument =
  components["schemas"]["GovernanceDocument"];
export type GovernanceSort = components["schemas"]["GovernanceSort"];
export type GovernanceIssueType =
  "needs_review" | "expired" | "broken" | "unassigned";
export type GovernanceEditorialState =
  "draft" | "in_review" | "approved" | "archived";

export interface GovernanceQuery {
  issueType?: GovernanceIssueType[];
  spaceId?: string;
  /** A Project member ID, or the literal `unassigned`. */
  ownerUserId?: string;
  editorialState?: GovernanceEditorialState;
  sort?: GovernanceSort;
  cursor?: string;
  limit?: number;
}

export interface GovernanceService {
  readonly demo: boolean;
  list(
    projectId: string,
    query?: GovernanceQuery,
    signal?: AbortSignal,
  ): Promise<CoreProjectGovernance>;
  getHealth(documentId: string, signal?: AbortSignal): Promise<DocumentHealth>;
}

export const GOVERNANCE_ISSUE_LABEL: Record<GovernanceIssueType, string> = {
  needs_review: "需复核",
  expired: "已过期",
  broken: "潜在断链/变更影响",
  unassigned: "未指派负责人",
};

export const GOVERNANCE_ISSUE_SHORT_LABEL: Record<GovernanceIssueType, string> =
  {
    needs_review: "需复核",
    expired: "已过期",
    broken: "潜在断链",
    unassigned: "未指派",
  };

export const GOVERNANCE_SORT_LABEL: Record<GovernanceSort, string> = {
  urgency: "紧迫度最高",
  review_date: "最近复审日",
  expiration_date: "最近过期日",
};

export const GOVERNANCE_EDITORIAL_LABEL: Record<
  GovernanceEditorialState,
  string
> = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

export function governanceIssueTypeOf(
  value: string,
): GovernanceIssueType | null {
  return value in GOVERNANCE_ISSUE_LABEL
    ? (value as GovernanceIssueType)
    : null;
}

export function governanceMarkers(
  document: CoreGovernanceDocument,
): GovernanceIssueType[] {
  const markers: GovernanceIssueType[] = [];
  if (document.needsReview) markers.push("needs_review");
  if (document.expired) markers.push("expired");
  if (document.brokenReferences > 0) markers.push("broken");
  if (document.unassigned) markers.push("unassigned");
  return markers;
}

export function governanceMatches(
  document: CoreGovernanceDocument,
  query: GovernanceQuery,
): boolean {
  if (governanceMarkers(document).length === 0) return false;
  if (query.issueType && query.issueType.length > 0) {
    const markers = new Set(governanceMarkers(document));
    if (!query.issueType.some((marker) => markers.has(marker))) return false;
  }
  if (query.spaceId && document.spaceId !== query.spaceId) return false;
  if (query.ownerUserId === "unassigned") {
    if (!document.unassigned) return false;
  } else if (query.ownerUserId && document.ownerUserId !== query.ownerUserId) {
    return false;
  }
  if (
    query.editorialState &&
    !document.variants.some(
      (variant) => variant.editorialState === query.editorialState,
    )
  ) {
    return false;
  }
  return true;
}

function severity(document: CoreGovernanceDocument): number {
  if (document.expired) return 4;
  if (document.brokenReferences > 0) return 3;
  if (document.needsReview) return 2;
  if (document.unassigned) return 1;
  return 0;
}

function urgencyDate(document: CoreGovernanceDocument): string {
  if (document.expired && document.expirationDate)
    return document.expirationDate;
  if (document.needsReview && document.reviewDate) return document.reviewDate;
  return "";
}

function compareDate(left: string | null, right: string | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Mirrors the server's urgency/date/documentId tie-breaks. */
export function sortGovernanceDocuments(
  documents: CoreGovernanceDocument[],
  sort: GovernanceSort = "urgency",
): CoreGovernanceDocument[] {
  return [...documents].sort((left, right) => {
    if (sort === "review_date") {
      const compared = compareDate(left.reviewDate, right.reviewDate);
      if (compared !== 0) return compared;
    } else if (sort === "expiration_date") {
      const compared = compareDate(left.expirationDate, right.expirationDate);
      if (compared !== 0) return compared;
    } else {
      const leftSeverity = severity(left);
      const rightSeverity = severity(right);
      if (leftSeverity !== rightSeverity) return rightSeverity - leftSeverity;
      const leftDate = urgencyDate(left);
      const rightDate = urgencyDate(right);
      if (leftDate !== rightDate) {
        if (leftDate === "") return 1;
        if (rightDate === "") return -1;
        return leftDate < rightDate ? -1 : 1;
      }
    }
    return left.documentId < right.documentId
      ? -1
      : left.documentId > right.documentId
        ? 1
        : 0;
  });
}

/** Stable, colored badge text for one marker. */
export function governanceMarkerTone(
  marker: GovernanceIssueType,
): "danger" | "warning" | "info" | "neutral" {
  switch (marker) {
    case "expired":
      return "danger";
    case "broken":
      return "warning";
    case "needs_review":
      return "info";
    case "unassigned":
      return "neutral";
  }
}
