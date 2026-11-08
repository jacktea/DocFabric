import { useEffect, useMemo, useState } from "react";
import type { Organization, Project } from "../../types.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  teamIdempotencyKey,
  type CoreProjectMember,
  type CoreTeam,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";

interface TeamsHubProps {
  currentOrg: Organization;
  projects: Project[];
  demo: boolean;
}

export const TeamsHub: React.FC<TeamsHubProps> = ({
  currentOrg,
  projects,
  demo,
}) => {
  const { connection } = useCoreConnection();
  const service = useMemo<TeamService>(
    () =>
      demo
        ? new FixtureTeamService()
        : new HttpTeamService(coreBaseUrl(connection), coreHeaders(connection)),
    [demo, connection],
  );
  const organizationId = demo ? "org-1" : currentOrg.id;

  const [teams, setTeams] = useState<CoreTeamSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [memberError, setMemberError] = useState<string | null>(null);

  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    value: CoreTeam;
    etag: string;
  } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");

  const loadTeams = async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await service.listTeams(organizationId, { limit: 100 });
      setTeams(page.items);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const loadMembers = async () => {
    setMemberError(null);
    try {
      const projectIds = projects.length
        ? projects.map((project) => project.id)
        : ["project"];
      const results = await Promise.all(
        projectIds.map((projectId) =>
          service.listProjectMembers(projectId, { limit: 100 }),
        ),
      );
      const merged = new Map<string, CoreProjectMember>();
      for (const page of results)
        for (const member of page.items)
          if (!merged.has(member.userId)) merged.set(member.userId, member);
      setMembers(
        [...merged.values()].sort((a, b) =>
          a.displayName.localeCompare(b.displayName),
        ),
      );
    } catch (err) {
      setMembers([]);
      setMemberError((err as Error).message);
    }
  };

  useEffect(() => {
    void loadTeams();
    void loadMembers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, service]);

  const openTeam = async (teamId: string) => {
    setSelected(teamId);
    setDetail(null);
    setDetailError(null);
    setNotice(null);
    try {
      const tagged = await service.getTeam(teamId);
      setDetail(tagged);
      setName(tagged.value.name);
      setDescription(tagged.value.description);
      setSelectedMembers(tagged.value.members.map((m) => m.userId));
    } catch (err) {
      setDetailError((err as Error).message);
    }
  };

  const saveTeam = async () => {
    if (!detail) return;
    setSaving(true);
    setNotice(null);
    setDetailError(null);
    try {
      let tagged = detail;
      if (
        name.trim() !== detail.value.name ||
        description !== detail.value.description
      ) {
        tagged = await service.updateTeam(
          detail.value.teamId,
          { name: name.trim(), description },
          tagged.etag,
        );
      }
      const current = tagged.value.members.map((m) => m.userId);
      if (
        JSON.stringify([...current].sort()) !==
        JSON.stringify([...selectedMembers].sort())
      ) {
        tagged = await service.replaceTeamMembers(
          tagged.value.teamId,
          selectedMembers,
          tagged.etag,
        );
      }
      setDetail(tagged);
      setName(tagged.value.name);
      setDescription(tagged.value.description);
      setSelectedMembers(tagged.value.members.map((m) => m.userId));
      setNotice("团队与成员已保存（PUT + If-Match）。");
      await loadTeams();
    } catch (err) {
      setDetailError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const createTeam = async () => {
    if (!createName.trim()) {
      setDetailError("团队名称不能为空（422 前置校验）。");
      return;
    }
    setSaving(true);
    setDetailError(null);
    try {
      const tagged = await service.createTeam(
        organizationId,
        {
          name: createName.trim(),
          description: createDescription,
          memberIds: [],
        },
        teamIdempotencyKey("teamcreate"),
      );
      setCreateOpen(false);
      setCreateName("");
      setCreateDescription("");
      setNotice("团队已创建；可在右侧添加成员。");
      await loadTeams();
      await openTeam(tagged.value.teamId);
    } catch (err) {
      setDetailError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const detailValue = detail?.value ?? null;
  const candidates = useMemo<CoreProjectMember[]>(() => {
    const merged = new Map<string, CoreProjectMember>();
    for (const member of members) merged.set(member.userId, member);
    for (const member of detailValue?.members ?? [])
      if (!merged.has(member.userId))
        merged.set(member.userId, {
          userId: member.userId,
          displayName: member.displayName,
          role: "viewer",
          sources: [],
        });
    return [...merged.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
  }, [members, detailValue]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-50">
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-800">团队</h1>
          <p className="text-xs text-slate-500 mt-1">
            团队是组织级身份，可在项目中作为独立授权来源；不是第五种默认角色，也不形成文档
            ACL。
          </p>
        </div>
        <button
          type="button"
          className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          onClick={() => setCreateOpen(true)}
        >
          新建团队
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="px-6 py-2 bg-emerald-50 text-emerald-800 text-xs border-b border-emerald-200"
        >
          {notice}
        </div>
      )}

      <div className="flex-1 flex overflow-hidden">
        <div className="w-1/2 min-w-[320px] border-r border-slate-200 bg-white overflow-y-auto">
          {loading ? (
            <p className="p-6 text-xs text-slate-500">正在加载团队…</p>
          ) : error ? (
            <div className="p-6 text-xs text-rose-700" role="alert">
              {error}
              <button
                type="button"
                className="ml-2 underline"
                onClick={() => void loadTeams()}
              >
                重试
              </button>
            </div>
          ) : teams.length === 0 ? (
            <p className="p-6 text-xs text-slate-500">
              该组织还没有团队。团队创建后可在项目成员页授予项目/空间角色。
            </p>
          ) : (
            <ul>
              {teams.map((team) => (
                <li key={team.teamId}>
                  <button
                    type="button"
                    onClick={() => void openTeam(team.teamId)}
                    className={`w-full text-left px-4 py-3 border-b border-slate-100 hover:bg-slate-50 ${
                      selected === team.teamId ? "bg-brand-50" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-slate-800">
                        {team.name}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {team.memberCount} 人
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                      {team.description || "无描述"}
                    </p>
                    <p className="text-[10px] text-slate-400 mt-1 font-mono">
                      {team.teamId}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {!selected ? (
            <p className="text-xs text-slate-500">
              选择左侧团队查看成员与属性；成员只允许来自当前组织，移除团队授权不会删除直接授权。
            </p>
          ) : detailError && !detail ? (
            <div role="alert" className="text-xs text-rose-700">
              {detailError}
            </div>
          ) : detailValue ? (
            <div className="space-y-5 max-w-2xl">
              <div>
                <label className="text-[11px] text-slate-500">团队名称</label>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-500">描述</label>
                <textarea
                  value={description}
                  rows={2}
                  onChange={(event) => setDescription(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-500">
                    成员（{selectedMembers.length}）
                  </span>
                  {memberError && (
                    <span className="text-[10px] text-rose-600">
                      成员目录不可用：{memberError}
                    </span>
                  )}
                </div>
                <div className="mt-2 rounded-lg border border-slate-200 divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {candidates.length === 0 ? (
                    <p className="p-3 text-[11px] text-slate-400">
                      没有可添加的组织成员；候选名册来自当前组织可见项目的成员。
                    </p>
                  ) : (
                    candidates.map((member) => (
                      <label
                        key={member.userId}
                        className="flex items-center gap-2 px-3 py-2 text-xs text-slate-700"
                      >
                        <input
                          type="checkbox"
                          checked={selectedMembers.includes(member.userId)}
                          onChange={(event) =>
                            setSelectedMembers((current) =>
                              event.target.checked
                                ? [...new Set([...current, member.userId])]
                                : current.filter((id) => id !== member.userId),
                            )
                          }
                        />
                        {member.displayName}
                        <span className="text-[10px] text-slate-400 font-mono">
                          {member.userId}
                        </span>
                        {member.sources.some((s) => s.kind === "team") && (
                          <span className="text-[10px] text-brand-600">
                            已通过团队继承
                          </span>
                        )}
                      </label>
                    ))
                  )}
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  移除成员会触发服务端“最后管理员保护”：若项目仅靠团队维持管理员，操作返回
                  409 LAST_ADMINISTRATOR 而不是静默降权。
                </p>
              </div>
              {detailError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800"
                >
                  {detailError}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveTeam()}
                  className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  保存团队
                </button>
                <span className="text-[10px] text-slate-400">
                  写操作使用 If-Match ETag；团队 ID 与组织归属不可变。
                </span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">正在加载团队详情…</p>
          )}
        </div>
      </div>

      {createOpen && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl shadow-xl w-[420px] p-5">
            <h2 className="text-sm font-semibold text-slate-800">新建团队</h2>
            <p className="text-[11px] text-slate-500 mt-1">
              团队名称在同一组织内唯一；创建后可添加组织成员。
            </p>
            {detailError && (
              <div role="alert" className="mt-3 text-[11px] text-rose-700">
                {detailError}
              </div>
            )}
            <div className="mt-4 space-y-3">
              <div>
                <label className="text-[11px] text-slate-500">名称</label>
                <input
                  value={createName}
                  onChange={(event) => setCreateName(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-500">描述</label>
                <textarea
                  value={createDescription}
                  rows={2}
                  onChange={(event) => setCreateDescription(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-2 rounded-lg border border-slate-200 text-xs"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void createTeam()}
                className="px-3 py-2 rounded-lg bg-brand-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
