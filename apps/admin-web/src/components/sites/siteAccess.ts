import type {
  SiteAudienceCoverage,
  SiteAudienceExposure,
  SiteAudienceRisk,
} from "../../services/siteService.ts";

/** Frozen decision B.4 / ADR-003 rule 7 + ADR-041 (Phase 7):
 * Audience is a classification label, never an ACL, an access mode or
 * authentication. Both `public` and `restricted` are real deliverable modes. */
export const ACCESS_POLICY_MODES: {
  key: "public" | "restricted";
  label: string;
  badge: string;
  note: string;
  requirement: string;
}[] = [
  {
    key: "public",
    label: "公开访问",
    badge: "匿名可读",
    note: "任何知道站点地址的读者均可自由访问，无需身份凭证。",
    requirement: "无需登录，适合帮助中心与公开文档",
  },
  {
    key: "restricted",
    label: "受限访问",
    badge: "需登录鉴权",
    note: "仅限已登录的当前组织成员且具备本项目访问权限的用户阅读，权限收回即时生效。",
    requirement: "需登录并实时校验项目成员身份，适合内部知识库",
  },
];

export const AUDIENCE_LABELS: Record<string, string> = {
  Public: "Public（公开）",
  Customer: "Customer（客户）",
  Partner: "Partner（合作伙伴）",
  Internal: "Internal（内部）",
  Private: "Private（私有）",
};

export type RiskStateKind =
  "restricted" | "no-exposure" | "unconfirmed" | "stale" | "confirmed";

export type RiskState = {
  kind: RiskStateKind;
  /** Flagged pairs the stored confirmation does not cover (stale only). */
  uncovered: SiteAudienceExposure[];
};

/** Identity key for one anonymous exposure/coverage entry. Documents and FAQs
 * are separate families (ADR-034) and must never collapse on equal strings. */
export function exposureKey(entry: {
  documentId?: string;
  faqId?: string;
}): string {
  return entry.faqId
    ? `faq:${entry.faqId}`
    : `document:${entry.documentId ?? ""}`;
}

export function exposureIdentity(entry: {
  documentId?: string;
  faqId?: string;
}): string {
  return entry.faqId ?? entry.documentId ?? "";
}

/** Derived, mutually exclusive panel state. `stale` on the wire already
 * reports flagged ⊄ covered; the uncovered list re-derives the same pairs
 * for display so the UI never re-implements server enforcement. */
export function riskState(risk: SiteAudienceRisk): RiskState {
  if (risk.accessMode !== "public") {
    return { kind: "restricted", uncovered: [] };
  }
  if (risk.flagged.length === 0) {
    return { kind: "no-exposure", uncovered: [] };
  }
  if (!risk.confirmation) {
    return { kind: "unconfirmed", uncovered: risk.flagged };
  }
  const covered = new Set(
    risk.confirmation.covered.map(
      (pair) => `${exposureKey(pair)}/${pair.audience}`,
    ),
  );
  const uncovered = risk.flagged.filter(
    (entry) => !covered.has(`${exposureKey(entry)}/${entry.audience}`),
  );
  return {
    kind: uncovered.length > 0 ? "stale" : "confirmed",
    uncovered,
  };
}

/** The confirmation request body is always exactly the exposure the admin
 * currently sees — the server rejects anything else under the Site lock. */
export function coverageFromFlagged(
  flagged: SiteAudienceExposure[],
): SiteAudienceCoverage[] {
  return flagged.map((entry) => {
    if (entry.faqId) return { faqId: entry.faqId, audience: entry.audience };
    if (entry.documentId)
      return { documentId: entry.documentId, audience: entry.audience };
    throw new Error("audience exposure requires exactly one identity");
  });
}

export function hasAudienceRiskIssue(
  issues?: readonly { pointer: string; code: string }[],
): boolean {
  if (!issues || issues.length === 0) return false;
  return issues.some((issue) =>
    /^\/(?:documents|faqs)\/[^/]+\/audience$/.test(issue.pointer),
  );
}

export function audienceLabel(audience: string): string {
  return AUDIENCE_LABELS[audience] ?? audience;
}

export function formatConfirmedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}
