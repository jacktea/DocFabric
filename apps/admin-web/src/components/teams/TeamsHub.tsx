import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Label,
  Textarea,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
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
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  type OrganizationMemberService,
} from "../../services/organizationMemberService.ts";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import {
  AsyncState,
  CopyableId,
  DialogTitleWithHelp,
  FormActions,
  FormField,
  ListPage,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { shortIdentifierHint } from "../patterns/patternHelpers.ts";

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
  // `projects` remains part of the shell contract (App passes the current
  // Organization's Projects) but team membership now comes from the
  // Organization directory, not a per-Project fan-out.
  void projects;
  const service = useMemo<TeamService>(
    () =>
      demo
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const organizationId = demo ? "org-1" : currentOrg.id;
  const memberService = useMemo<OrganizationMemberService>(
    () =>
      demo
        ? new FixtureOrganizationMemberService({ organizationId: "org-1" })
        : new HttpOrganizationMemberService(),
    [demo],
  );

  const [teams, setTeams] = useState<CoreTeamSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [memberError, setMemberError] = useState<string | null>(null);

  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    value: CoreTeam;
    etag: string;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ViewError | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const createNameInputRef = useRef<HTMLInputElement>(null);
  const createOpenerRef = useRef<HTMLElement | null>(null);

  const loadTeams = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const items = [];
      let cursor: string | undefined;
      do {
        const page = await service.listTeams(organizationId, {
          limit: 100,
          cursor,
        });
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      if (seq !== loadSeqRef.current) return;
      setTeams(items);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setTeams([]);
      setSelected(null);
      setDetail(null);
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [organizationId, service]);

  const loadMembers = useCallback(async () => {
    setMemberError(null);
    try {
      // P8-T017: one Organization member directory read (cursor-complete)
      // replaces the per-Project roster fan-out and the fake `"project"` ID
      // request that a single 403 could turn into an empty list.
      const items = [];
      let cursor: string | undefined;
      do {
        const page = await memberService.listMembers(
          organizationId,
          cursor,
          100,
        );
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      setMembers(
        items
          .map((member) => ({
            userId: member.userId,
            displayName: member.displayName,
            role: member.role,
            sources: [{ kind: "direct" as const, role: member.role }],
          }))
          .sort((a, b) => a.displayName.localeCompare(b.displayName)),
      );
    } catch (err) {
      setMembers([]);
      setMemberError((err as Error).message);
    }
  }, [memberService, organizationId]);

  useEffect(() => {
    setTeams([]);
    setMembers([]);
    setSelected(null);
    setDetail(null);
    setDetailError(null);
    setNotice(null);
    setCreateOpen(false);
    setCreateError(null);
    void loadTeams();
    void loadMembers();
  }, [loadTeams, loadMembers]);

  const openTeam = async (teamId: string) => {
    const seq = ++detailSeqRef.current;
    setSelected(teamId);
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    setNotice(null);
    try {
      const tagged = await service.getTeam(teamId);
      if (seq !== detailSeqRef.current) return;
      setDetail(tagged);
      setName(tagged.value.name);
      setDescription(tagged.value.description);
      setSelectedMembers(tagged.value.members.map((m) => m.userId));
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      if (errorStatus(err) === 401) {
        setTeams([]);
        setSelected(null);
        setDetail(null);
        setError(viewErrorFrom(err));
      } else {
        setDetailError(viewErrorFrom(err));
      }
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  };

  const resetDetailDraft = (tagged: { value: CoreTeam; etag: string }) => {
    setName(tagged.value.name);
    setDescription(tagged.value.description);
    setSelectedMembers(tagged.value.members.map((m) => m.userId));
    setDetailError(null);
  };

  const saveTeam = async () => {
    if (!detail || saving) return;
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
      if (errorStatus(err) === 401) {
        setTeams([]);
        setSelected(null);
        setDetail(null);
        setError(viewErrorFrom(err));
      } else {
        setDetailError(viewErrorFrom(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const openCreateDialog = (trigger?: HTMLElement | null) => {
    createOpenerRef.current =
      trigger ?? (document.activeElement as HTMLElement | null);
    setCreateError(null);
    setCreateOpen(true);
  };

  const createTeam = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!createName.trim()) {
      setCreateError("团队名称不能为空（422 前置校验）。");
      createNameInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setCreateError(null);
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
      if (errorStatus(err) === 401) {
        setCreateOpen(false);
        setTeams([]);
        setSelected(null);
        setDetail(null);
        setError(viewErrorFrom(err));
      } else {
        setCreateError((err as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const detailValue = detail?.value ?? null;
  const detailDirty = Boolean(
    detailValue &&
    (name.trim() !== detailValue.name ||
      description !== detailValue.description ||
      JSON.stringify([...detailValue.members.map((m) => m.userId)].sort()) !==
        JSON.stringify([...selectedMembers].sort())),
  );

  const candidates = useMemo<CoreProjectMember[]>(() => {
    const merged = new Map<string, CoreProjectMember>();
    for (const member of members) merged.set(member.userId, member);
    for (const member of detailValue?.members ?? []) {
      if (!merged.has(member.userId)) {
        merged.set(member.userId, {
          userId: member.userId,
          displayName: member.displayName,
          role: "viewer",
          sources: [],
        });
      }
    }
    return [...merged.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
  }, [members, detailValue]);

  const duplicateMemberNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const member of candidates) {
      const key = member.displayName.trim();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set(
      [...counts.entries()]
        .filter(([, count]) => count > 1)
        .map(([key]) => key),
    );
  }, [candidates]);

  if (loading && teams.length === 0) {
    return (
      <AsyncState state="loading" variant="page" loadingLabel="正在加载团队" />
    );
  }

  if (error && teams.length === 0) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法加载团队"
        primaryAction={{ label: "重试加载", onClick: () => void loadTeams() }}
      />
    );
  }

  return (
    <>
      <ListPage
        as="main"
        header={{
          title: "团队",
          meta: <StatusBadge tone="neutral">共 {teams.length} 个</StatusBadge>,
          description:
            "团队是组织级身份，可在项目中作为独立授权来源；不是第五种默认角色，也不形成文档 ACL。",
          actions: (
            <Button
              type="button"
              size="sm"
              onClick={(event) => openCreateDialog(event.currentTarget)}
            >
              <ConsoleIcon name="add" size={16} />
              新建团队
            </Button>
          ),
        }}
        banners={
          notice ? (
            <Alert variant="success" role="status">
              <ConsoleIcon name="check_circle" size={16} />
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          ) : undefined
        }
      >
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <Section title="团队列表" variant="flush">
            {teams.length === 0 ? (
              <AsyncState
                state="empty"
                variant="compact"
                icon="groups"
                title="该组织还没有团队"
                description="团队创建后可在项目成员页授予项目/空间角色。"
                primaryAction={{
                  label: "新建团队",
                  onClick: () => openCreateDialog(),
                }}
              />
            ) : (
              <ul className="divide-y divide-border">
                {teams.map((team) => {
                  const isSelected = selected === team.teamId;
                  return (
                    <li key={team.teamId}>
                      <button
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => void openTeam(team.teamId)}
                        className={cn(
                          "w-full px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          isSelected
                            ? "bg-accent text-accent-foreground"
                            : "hover:bg-secondary/60",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "truncate text-sm font-medium",
                              isSelected
                                ? "text-accent-foreground"
                                : "text-foreground",
                            )}
                          >
                            {team.name}
                          </span>
                          <StatusBadge tone={isSelected ? "accent" : "neutral"}>
                            {team.memberCount} 人
                          </StatusBadge>
                        </div>
                        <p
                          className={cn(
                            "mt-1 line-clamp-2 text-xs",
                            isSelected
                              ? "text-accent-foreground/90"
                              : "text-muted-foreground",
                          )}
                        >
                          {team.description || "无描述"}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section
            title={detailValue ? detailValue.name : "团队详情"}
            description={
              detailValue
                ? "写操作使用 If-Match ETag；团队 ID 与组织归属不可变。"
                : undefined
            }
            actions={
              detailValue ? (
                <CopyableId value={detailValue.teamId} label="团队 ID" />
              ) : undefined
            }
          >
            {!selected ? (
              <AsyncState
                state="empty"
                variant="compact"
                icon="group"
                title="请选择左侧团队"
                description="选择左侧团队查看成员与属性；成员只允许来自当前组织，移除团队授权不会删除直接授权。"
              />
            ) : detailLoading ? (
              <AsyncState
                state="loading"
                variant="compact"
                loadingLabel="正在加载团队详情…"
              />
            ) : detailError && !detail ? (
              <AsyncState
                state="error"
                variant="compact"
                error={detailError}
                title="无法加载团队详情"
                primaryAction={{
                  label: "重试",
                  onClick: () => void openTeam(selected),
                }}
              />
            ) : detailValue ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveTeam();
                }}
                className="space-y-4"
              >
                <FormField
                  id="team-detail-name"
                  label="团队名称"
                  required
                  disabled={saving}
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={name}
                      disabled={saving}
                      onChange={(event) => setName(event.target.value)}
                    />
                  )}
                </FormField>

                <FormField
                  id="team-detail-description"
                  label="描述"
                  disabled={saving}
                >
                  {(controlProps) => (
                    <Textarea
                      {...controlProps}
                      rows={2}
                      value={description}
                      disabled={saving}
                      onChange={(event) => setDescription(event.target.value)}
                    />
                  )}
                </FormField>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-[13px] font-medium">
                      成员（{selectedMembers.length}）
                    </Label>
                    {memberError && (
                      <span className="text-xs text-destructive-surface-foreground">
                        成员目录不可用：{memberError}
                      </span>
                    )}
                  </div>

                  <div className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface">
                    {candidates.length === 0 ? (
                      <p className="p-3 text-xs text-muted-foreground">
                        没有可添加的组织成员；候选名册来自当前组织可见项目的成员。
                      </p>
                    ) : (
                      candidates.map((member) => {
                        const checkboxId = `team-member-${member.userId}`;
                        const checked = selectedMembers.includes(member.userId);
                        return (
                          <div
                            key={member.userId}
                            className="flex items-center gap-2.5 px-3 py-2"
                          >
                            <Checkbox
                              id={checkboxId}
                              checked={checked}
                              disabled={saving}
                              onCheckedChange={(nextChecked) =>
                                setSelectedMembers((current) =>
                                  nextChecked === true
                                    ? [...new Set([...current, member.userId])]
                                    : current.filter(
                                        (id) => id !== member.userId,
                                      ),
                                )
                              }
                            />
                            <Label
                              htmlFor={checkboxId}
                              className="flex flex-1 cursor-pointer flex-wrap items-center gap-2 text-xs font-normal text-foreground"
                            >
                              <span className="font-medium">
                                {member.displayName}
                              </span>
                              {duplicateMemberNames.has(
                                member.displayName.trim(),
                              ) && (
                                <span className="font-mono text-xs text-muted-foreground">
                                  {shortIdentifierHint(member.userId)}
                                </span>
                              )}
                              {member.sources.some(
                                (s) => s.kind === "team",
                              ) && (
                                <StatusBadge tone="info">
                                  已通过团队继承
                                </StatusBadge>
                              )}
                            </Label>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    移除成员会触发服务端“最后管理员保护”：若项目仅靠团队维持管理员，操作返回
                    409 LAST_ADMINISTRATOR 而不是静默降权。
                  </p>
                </div>

                {detailError && (
                  <Alert variant="destructive">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription>{detailError.message}</AlertDescription>
                  </Alert>
                )}

                <FormActions
                  dirty={detailDirty}
                  saving={saving}
                  submitLabel="保存团队"
                  cancelLabel="重置"
                  submitDisabled={saving}
                  cancelDisabled={!detailDirty || saving}
                  onCancel={() => resetDetailDraft(detail!)}
                />
              </form>
            ) : null}
          </Section>
        </div>
      </ListPage>

      <Dialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && saving) return;
          setCreateOpen(nextOpen);
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!saving}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            createNameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const opener = createOpenerRef.current;
            createOpenerRef.current = null;
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (saving) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitleWithHelp help="团队名称在同一组织内唯一；创建后可添加组织成员。">
              新建团队
            </DialogTitleWithHelp>
          </DialogHeader>

          <form
            onSubmit={(event) => void createTeam(event)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody>
              {createError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}

              <FormField
                id="create-team-name"
                label="名称"
                required
                disabled={saving}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={createNameInputRef}
                    value={createName}
                    disabled={saving}
                    onChange={(event) => setCreateName(event.target.value)}
                    placeholder="例如：平台工程团队"
                  />
                )}
              </FormField>

              <FormField
                id="create-team-description"
                label="描述"
                disabled={saving}
              >
                {(controlProps) => (
                  <Textarea
                    {...controlProps}
                    rows={2}
                    value={createDescription}
                    disabled={saving}
                    onChange={(event) =>
                      setCreateDescription(event.target.value)
                    }
                  />
                )}
              </FormField>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                loading={saving}
                loadingText="创建中…"
                disabled={saving}
              >
                创建
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
};
