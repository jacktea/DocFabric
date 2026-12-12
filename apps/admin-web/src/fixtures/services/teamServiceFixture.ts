// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import { randomId } from "../../utils/randomId.ts";
import type {
  TeamService,
  TeamListOptions,
  CoreTeamSummary,
  CoreCreateTeam,
  CoreTeam,
  CoreUpdateTeam,
  CoreProjectMember,
} from "../../services/teamService.ts";
import { teamHttpError } from "../../services/teamService.ts";

export class FixtureTeamService implements TeamService {
  readonly demo = true;
  private readonly entries = new Map<string, FixtureTeamEntry>();
  private counter = 0;

  constructor() {
    this.add(
      "team-platform",
      "平台工程",
      "负责开放平台与 API 定义的工程团队。",
      ["user-admin", "user-editor-1"],
    );
    this.add("team-review", "内容治理", "负责审核规范与术语一致性。", [
      "user-reviewer",
    ]);
  }

  private add(
    teamId: string,
    name: string,
    description: string,
    userIds: string[],
  ) {
    this.entries.set(teamId, {
      team: {
        teamId,
        organizationId: FIXTURE_TEAM_ORGANIZATION,
        name,
        description,
        members: userIds.map((userId) => ({
          userId,
          displayName: fixtureDisplayName(userId),
        })),
      },
      etag: `"team-${teamId}-${this.counter++}"`,
    });
  }

  private entry(teamId: string): FixtureTeamEntry {
    const found = this.entries.get(teamId);
    if (!found) throw teamHttpError(404, { code: "NOT_FOUND" }, "fixture");
    return found;
  }

  async listTeams(
    organizationId: string,
    options: TeamListOptions = {},
    _signal?: AbortSignal,
  ): Promise<{ items: CoreTeamSummary[]; nextCursor: string | null }> {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw teamHttpError(400, {}, "fixture");
    const offset = options.cursor ? Number(options.cursor.split(":")[1]) : 0;
    const all = [...this.entries.values()]
      .filter((e) => e.team.organizationId === organizationId)
      .sort((a, b) => a.team.teamId.localeCompare(b.team.teamId))
      .map((e) => ({
        teamId: e.team.teamId,
        organizationId: e.team.organizationId,
        name: e.team.name,
        description: e.team.description,
        memberCount: e.team.members.length,
      }));
    const page = all.slice(offset, offset + limit);
    const next = offset + page.length;
    return {
      items: structuredClone(page),
      nextCursor: next < all.length ? `teams:${next}` : null,
    };
  }

  async createTeam(
    organizationId: string,
    input: CoreCreateTeam,
    key?: string,
  ): Promise<Tagged<CoreTeam>> {
    void organizationId;
    if (!key) throw teamHttpError(400, {}, "fixture");
    if (!input.name.trim())
      throw teamHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    const teamId = `tm-${randomId().slice(0, 6)}`;
    this.add(
      teamId,
      input.name.trim(),
      input.description ?? "",
      input.memberIds ?? [],
    );
    return this.getTeam(teamId);
  }

  async getTeam(
    teamId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async updateTeam(
    teamId: string,
    input: CoreUpdateTeam,
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    if (etag !== entry.etag)
      throw teamHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    if (input.name !== undefined && !input.name.trim())
      throw teamHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (input.name !== undefined) entry.team.name = input.name.trim();
    if (input.description !== undefined)
      entry.team.description = input.description;
    entry.etag = `"team-${teamId}-${this.counter++}"`;
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async replaceTeamMembers(
    teamId: string,
    userIds: string[],
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    if (etag !== entry.etag)
      throw teamHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    entry.team.members = [...new Set(userIds)].map((userId) => ({
      userId,
      displayName: fixtureDisplayName(userId),
    }));
    entry.etag = `"team-${teamId}-${this.counter++}"`;
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async listProjectMembers(
    _projectId: string,
    _options: TeamListOptions = {},
    _signal?: AbortSignal,
  ): Promise<{ items: CoreProjectMember[]; nextCursor: string | null }> {
    const byUser = new Map<string, CoreProjectMember>();
    for (const member of FIXTURE_DIRECT_MEMBERS)
      byUser.set(member.userId, structuredClone(member));
    for (const [userId, grant] of Object.entries(FIXTURE_TEAM_ROLES)) {
      const team = this.entries.get(grant.teamId);
      if (!team || !team.team.members.some((m) => m.userId === userId))
        continue;
      const current = byUser.get(userId);
      const source = {
        kind: "team" as const,
        role: grant.role as CoreProjectMember["role"],
        teamId: grant.teamId,
        teamName: team.team.name,
      };
      if (current) current.sources.unshift(source);
      else
        byUser.set(userId, {
          userId,
          displayName: fixtureDisplayName(userId),
          role: grant.role as CoreProjectMember["role"],
          sources: [source],
        });
    }
    return {
      items: [...byUser.values()].sort((a, b) =>
        a.userId.localeCompare(b.userId),
      ),
      nextCursor: null,
    };
  }
}

const FIXTURE_TEAM_ROLES: Record<string, { role: string; teamId: string }> = {
  "user-admin": { role: "administrator", teamId: "team-platform" },
  "user-editor-1": { role: "editor", teamId: "team-platform" },
  "user-reviewer": { role: "reviewer", teamId: "team-review" },
};

const FIXTURE_DIRECT_MEMBERS: CoreProjectMember[] = [
  {
    userId: "user-admin",
    displayName: "李文华",
    role: "administrator",
    sources: [
      { kind: "direct", role: "administrator", teamId: null, teamName: null },
    ],
  },
  {
    userId: "user-viewer",
    displayName: "赵晓",
    role: "viewer",
    sources: [{ kind: "direct", role: "viewer", teamId: null, teamName: null }],
  },
];

function fixtureDisplayName(userId: string): string {
  const names: Record<string, string> = {
    "user-admin": "李文华",
    "user-editor-1": "王敏",
    "user-reviewer": "陈静",
    "user-viewer": "赵晓",
  };
  return names[userId] ?? userId;
}

export const FIXTURE_TEAM_ORGANIZATION = "org-1";

interface FixtureTeamEntry {
  team: CoreTeam;
  etag: string;
}
