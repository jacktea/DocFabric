import type {
  CoreProjectMember,
  TeamService,
} from "../../services/teamService.ts";
import type { ComboboxOption } from "@docfabric/ui";

export const MEMBER_ROLE_LABELS: Record<CoreProjectMember["role"], string> = {
  administrator: "管理员",
  editor: "编辑者",
  reviewer: "审阅员",
  viewer: "查看者",
};

export interface ReviewerCandidateOption {
  userId: string;
  displayName: string;
  username?: string | null;
  description?: string;
}

export async function loadAllProjectMembers(
  teamService: TeamService,
  projectId: string,
  signal?: AbortSignal,
  maxPages = 50,
): Promise<CoreProjectMember[]> {
  const items: CoreProjectMember[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let pages = 0; pages < maxPages; pages += 1) {
    signal?.throwIfAborted();
    const result = await teamService.listProjectMembers(
      projectId,
      { limit: 100, cursor },
      signal,
    );
    items.push(...result.items);
    const next = result.nextCursor;
    if (!next || next === cursor || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  // A principal may appear in both direct and team-derived sources; collapse
  // by userId while preserving every source for the picker description.
  const byUser = new Map<string, CoreProjectMember>();
  for (const member of items) {
    const existing = byUser.get(member.userId);
    if (!existing) {
      byUser.set(member.userId, member);
      continue;
    }
    const sources = [...existing.sources];
    for (const source of member.sources) {
      if (
        !sources.some(
          (candidate) =>
            candidate.kind === source.kind &&
            candidate.role === source.role &&
            (candidate.teamId ?? null) === (source.teamId ?? null),
        )
      ) {
        sources.push(source);
      }
    }
    byUser.set(member.userId, { ...existing, sources });
  }
  return [...byUser.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, "zh-CN"),
  );
}

export function memberSourcesSummary(member: CoreProjectMember): string {
  const parts: string[] = [];
  for (const source of member.sources) {
    if (source.kind === "team") {
      parts.push(source.teamName ? `团队 · ${source.teamName}` : "团队派生");
    } else {
      parts.push("直接成员");
    }
  }
  return parts.length > 0 ? parts.join(" / ") : "项目成员";
}

export function projectMemberOptionDescription(
  member: CoreProjectMember,
): string {
  const role = MEMBER_ROLE_LABELS[member.role] ?? member.role;
  return `${role} · ${memberSourcesSummary(member)}`;
}

export function projectMemberOptions(
  members: readonly CoreProjectMember[],
): ComboboxOption[] {
  return members.map((member) => ({
    value: member.userId,
    label: member.displayName,
    description: projectMemberOptionDescription(member),
    keywords: [
      member.userId,
      member.role,
      ...member.sources.map((source) => source.teamName ?? ""),
    ].filter(Boolean),
  }));
}

/**
 * Effective Project members eligible to review documents: Reviewer or
 * Administrator, including team-derived memberships returned by the server.
 */
export function projectReviewerCandidates(
  members: readonly CoreProjectMember[],
): CoreProjectMember[] {
  return members.filter(
    (member) =>
      member.role === "reviewer" ||
      member.role === "administrator" ||
      member.sources.some(
        (source) =>
          source.role === "reviewer" || source.role === "administrator",
      ),
  );
}

export function reviewerCandidateOptions(
  candidates: readonly ReviewerCandidateOption[],
): ComboboxOption[] {
  return candidates.map((candidate) => ({
    value: candidate.userId,
    label: candidate.displayName,
    description:
      candidate.description ??
      (candidate.username ? `@${candidate.username}` : undefined),
    keywords: [candidate.userId, candidate.username ?? ""].filter(Boolean),
  }));
}

export function projectMembersToReviewerCandidates(
  members: readonly CoreProjectMember[],
): ReviewerCandidateOption[] {
  return members.map((member) => ({
    userId: member.userId,
    displayName: member.displayName,
    description: projectMemberOptionDescription(member),
  }));
}
