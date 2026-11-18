import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Combobox,
  ConsoleIcon,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type ComboboxOption,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Project } from "../../types.ts";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import type {
  CoreEffectivePermissionExplanation,
  CorePermissionView,
  PermissionAction,
  PermissionMode,
  PermissionRole,
  PermissionService,
} from "../../services/permissionService.ts";
import {
  actionLabel,
  ADMIN_ONLY_ACTIONS,
  blockedReasonLabel,
  explainSourceLabel,
  FixturePermissionService,
  HttpPermissionService,
  MATRIX_ACTIONS,
  MATRIX_ROLES,
  modeChoicesForScope,
  modeLabel,
  roleLabel,
  scopeKind,
  sourceExplanation,
} from "../../services/permissionService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  type CoreOrganizationMember,
  type OrganizationMemberService,
} from "../../services/organizationMemberService.ts";
import {
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  AsyncState,
  CopyableId,
  FormField,
  PageHeader,
  PageShell,
  Section,
  StatusBadge,
  type StatusTone,
} from "../patterns/index.ts";
import {
  buildDisambiguatedLabels,
  shortIdentifierHint,
} from "../patterns/patternHelpers.ts";

const EMPTY_SELECT_SENTINEL = "__EMPTY_SELECT_VALUE__";

const ROLE_TONE: Record<PermissionRole, StatusTone> = {
  administrator: "success",
  reviewer: "warning",
  editor: "info",
  viewer: "neutral",
};

type ScopeLevel = "project" | "space" | "document";

interface ScopeQuery {
  spaceId?: string;
  documentId?: string;
}

interface MembersPermissionsViewProps {
  currentProject: Project;
  service?: PermissionService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

interface ActionCheckResult {
  action: string;
  ok: boolean;
  detail: string;
}

export const MembersPermissionsView: React.FC<MembersPermissionsViewProps> = ({
  currentProject,
  service,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      service ??
      (demoMode
        ? new FixturePermissionService()
        : new HttpPermissionService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const [perms, setPerms] = useState<PermissionService>(baseService);
  useEffect(() => setPerms(baseService), [baseService]);

  const fixtureSpaces = useMemo(
    () =>
      perms instanceof FixturePermissionService ? perms.knownSpaces() : [],
    [perms],
  );
  const fixtureDocuments = useMemo(
    () =>
      perms instanceof FixturePermissionService ? perms.knownDocuments() : [],
    [perms],
  );

  const documentCatalogService = useMemo<DocumentService | null>(
    () =>
      perms instanceof FixturePermissionService
        ? null
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [perms, currentProject.id],
  );
  const [liveSpaces, setLiveSpaces] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [liveDocuments, setLiveDocuments] = useState<
    { id: string; title: string; spaceId: string; spaceName: string }[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [scopeLevel, setScopeLevel] = useState<ScopeLevel>("project");
  const [spaceId, setSpaceId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [view, setView] = useState<CorePermissionView | null>(null);
  const [etag, setEtag] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // 动作检查（GET ?action= → 200/403/422 全部如实呈现）
  const [checkAction, setCheckAction] = useState<string>("edit");
  const [checkResult, setCheckResult] = useState<ActionCheckResult | null>(
    null,
  );

  // 直接/团队授权表单（提交后由服务器判定权限，不靠前端隐藏）
  const [grantTarget, setGrantTarget] = useState<"user" | "team">("user");
  const [grantUser, setGrantUser] = useState("");
  const [grantTeam, setGrantTeam] = useState("");
  const [grantRole, setGrantRole] = useState<"remove" | PermissionRole>(
    "editor",
  );
  const [grantMode, setGrantMode] = useState<"" | PermissionMode>("");
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [grantErrorCode, setGrantErrorCode] = useState<string | null>(null);

  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const orgMemberService = useMemo<OrganizationMemberService>(
    () =>
      demoMode
        ? new FixtureOrganizationMemberService({
            organizationId: currentProject.orgId,
          })
        : new HttpOrganizationMemberService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode, currentProject.orgId],
  );
  const [roster, setRoster] = useState<CoreProjectMember[]>([]);
  const [orgMembers, setOrgMembers] = useState<CoreOrganizationMember[]>([]);
  const [teams, setTeams] = useState<CoreTeamSummary[]>([]);
  const [rosterError, setRosterError] = useState<string | null>(null);

  // P7-T002 目标用户解释：只能读取服务器合成结果，不在前端推断来源。
  const [explainTarget, setExplainTarget] = useState("");
  const [explainResult, setExplainResult] =
    useState<CoreEffectivePermissionExplanation | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);

  useEffect(() => {
    setScopeLevel("project");
    setSpaceId("");
    setDocumentId("");
    setView(null);
    setEtag("");
    setError(null);
    setFeedback(null);
    setCheckResult(null);
    setGrantError(null);
    setGrantErrorCode(null);
    setExplainResult(null);
    setExplainError(null);
  }, [currentProject.id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [projectResult, orgResult] = await Promise.allSettled([
        Promise.all([
          teamService.listProjectMembers(currentProject.id, { limit: 100 }),
          teamService.listTeams(currentProject.orgId, { limit: 100 }),
        ]),
        orgMemberService.listMembers(currentProject.orgId, undefined, 100),
      ]);
      if (cancelled) return;
      if (projectResult.status === "fulfilled") {
        const [membersPage, teamsPage] = projectResult.value;
        setRoster(membersPage.items);
        setTeams(teamsPage.items);
        setRosterError(null);
      } else {
        setRoster([]);
        setTeams([]);
        setRosterError(
          projectResult.reason instanceof Error
            ? projectResult.reason.message
            : String(projectResult.reason),
        );
      }
      if (orgResult.status === "fulfilled") {
        setOrgMembers(orgResult.value.items);
      } else {
        setOrgMembers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [teamService, orgMemberService, currentProject.id, currentProject.orgId]);

  useEffect(() => {
    if (!documentCatalogService) {
      setLiveSpaces([]);
      setLiveDocuments([]);
      setCatalogLoading(false);
      setCatalogError(null);
      return;
    }
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError(null);
    void Promise.allSettled([
      documentCatalogService.listSpaces(currentProject.id),
      documentCatalogService.listDocuments(
        currentProject.id,
        undefined,
        controller.signal,
      ),
    ]).then(([spacesResult, docsResult]) => {
      if (controller.signal.aborted) return;
      if (spacesResult.status === "fulfilled") {
        setLiveSpaces(
          spacesResult.value.map((s) => ({ id: s.id, name: s.name })),
        );
      } else {
        setLiveSpaces([]);
      }
      if (docsResult.status === "fulfilled") {
        setLiveDocuments(
          docsResult.value.documents.map((d) => ({
            id: d.id,
            title: d.title,
            spaceId: d.spaceId,
            spaceName: d.spaceName,
          })),
        );
        setCatalogError(null);
      } else {
        setLiveDocuments([]);
        setCatalogError(
          docsResult.reason instanceof Error
            ? docsResult.reason.message
            : "无法加载文档目录",
        );
      }
      setCatalogLoading(false);
    });
    return () => controller.abort();
  }, [documentCatalogService, currentProject.id]);

  const availableSpaces = useMemo(
    () =>
      fixtureSpaces.length > 0
        ? fixtureSpaces.map((s) => ({
            id: s.id,
            name: s.name,
            modeHint: s.mode === "restricted" ? "受限" : "继承",
          }))
        : liveSpaces.map((s) => ({
            id: s.id,
            name: s.name,
            modeHint: undefined as string | undefined,
          })),
    [fixtureSpaces, liveSpaces],
  );

  const spaceNameById = useMemo(
    () => new Map(availableSpaces.map((s) => [s.id, s.name])),
    [availableSpaces],
  );

  const availableDocuments = useMemo(
    () =>
      fixtureDocuments.length > 0
        ? fixtureDocuments.map((d) => ({
            id: d.id,
            title: d.name,
            spaceId: d.spaceId,
            spaceName: spaceNameById.get(d.spaceId) ?? d.spaceId,
            modeHint: d.mode === "custom" ? "自定义" : "继承",
          }))
        : liveDocuments.map((d) => ({
            id: d.id,
            title: d.title,
            spaceId: d.spaceId,
            spaceName: d.spaceName || spaceNameById.get(d.spaceId) || "",
            modeHint: undefined as string | undefined,
          })),
    [fixtureDocuments, liveDocuments, spaceNameById],
  );

  const docTitleById = useMemo(
    () => new Map(availableDocuments.map((d) => [d.id, d.title])),
    [availableDocuments],
  );

  const spaceComboboxOptions = useMemo<ComboboxOption[]>(() => {
    const labels = buildDisambiguatedLabels(
      availableSpaces.map((s) => ({ id: s.id, label: s.name })),
    );
    return availableSpaces.map((s) => ({
      value: s.id,
      label: labels.get(s.id) ?? s.name,
      description: s.modeHint,
      keywords: [s.id],
    }));
  }, [availableSpaces]);

  const filteredDocuments = useMemo(
    () =>
      spaceId
        ? availableDocuments.filter((d) => d.spaceId === spaceId)
        : availableDocuments,
    [availableDocuments, spaceId],
  );

  const documentComboboxOptions = useMemo<ComboboxOption[]>(() => {
    const labels = buildDisambiguatedLabels(
      filteredDocuments.map((d) => ({
        id: d.id,
        label: d.title,
        secondary: d.spaceName || shortIdentifierHint(d.id),
      })),
    );
    return filteredDocuments.map((d) => ({
      value: d.id,
      label: labels.get(d.id) ?? d.title,
      description:
        [d.spaceName, d.modeHint].filter(Boolean).join(" · ") || undefined,
      keywords: [d.id, d.spaceName].filter(Boolean),
    }));
  }, [filteredDocuments]);

  const userOptions = useMemo(() => {
    const raw: {
      userId: string;
      displayName: string;
      secondary?: string | null;
      suffix: string;
    }[] = [];
    const seen = new Set<string>();
    const orgMemberById = new Map(orgMembers.map((m) => [m.userId, m]));
    for (const member of roster) {
      seen.add(member.userId);
      const orgMember = orgMemberById.get(member.userId) as
        (CoreOrganizationMember & { email?: string }) | undefined;
      raw.push({
        userId: member.userId,
        displayName: member.displayName,
        secondary: orgMember?.email,
        suffix: roleLabel(member.role),
      });
    }
    for (const member of orgMembers) {
      if (!seen.has(member.userId)) {
        const email = (member as CoreOrganizationMember & { email?: string })
          .email;
        raw.push({
          userId: member.userId,
          displayName: member.displayName,
          secondary: email,
          suffix: "组织成员",
        });
      }
    }
    const labels = buildDisambiguatedLabels(
      raw.map((item) => ({
        id: item.userId,
        label: item.displayName,
        secondary: item.secondary,
      })),
    );
    return raw.map((item) => ({
      userId: item.userId,
      displayName: item.displayName,
      label: `${labels.get(item.userId) ?? item.displayName}（${item.suffix}）`,
    }));
  }, [roster, orgMembers]);

  const rosterLabels = useMemo(
    () =>
      buildDisambiguatedLabels(
        roster.map((m) => ({ id: m.userId, label: m.displayName })),
      ),
    [roster],
  );

  const duplicateRosterNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of roster) {
      const key = m.displayName.trim();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set(
      [...counts.entries()]
        .filter(([, count]) => count > 1)
        .map(([key]) => key),
    );
  }, [roster]);

  const teamLabels = useMemo(
    () =>
      buildDisambiguatedLabels(
        teams.map((t) => ({ id: t.teamId, label: t.name })),
      ),
    [teams],
  );

  useEffect(() => {
    if (explainTarget && roster.some((m) => m.userId === explainTarget)) return;
    setExplainTarget(roster[0]?.userId ?? "");
    setExplainResult(null);
  }, [roster, explainTarget]);

  const scopeQuery: ScopeQuery = useMemo(() => {
    if (scopeLevel === "document" && documentId.trim()) {
      return { documentId: documentId.trim() };
    }
    if (scopeLevel === "space" && spaceId.trim()) {
      return { spaceId: spaceId.trim() };
    }
    return {};
  }, [scopeLevel, spaceId, documentId]);

  useEffect(() => {
    setExplainResult(null);
    setExplainError(null);
  }, [scopeQuery]);

  const scope = scopeKind(scopeQuery);
  useEffect(() => {
    if (scope === "document") setGrantTarget("user");
  }, [scope]);

  const modeChoices = modeChoicesForScope(scope);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setCheckResult(null);
    try {
      const tagged = await perms.getPermissions(currentProject.id, scopeQuery);
      if (seq !== loadSeqRef.current) return;
      setView(tagged.value);
      setEtag(tagged.etag);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setView(null);
      setEtag("");
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [perms, currentProject.id, scopeQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  const flashFeedback = (message: string) => {
    setFeedback(message);
    window.setTimeout(
      () => setFeedback((cur) => (cur === message ? null : cur)),
      6000,
    );
  };

  const runActionCheck = async () => {
    setCheckResult(null);
    setError(null);
    try {
      await perms.getPermissions(currentProject.id, {
        ...scopeQuery,
        action: checkAction,
      });
      setCheckResult({
        action: checkAction,
        ok: true,
        detail: `服务器允许：当前主体在该作用域具备「${actionLabel(checkAction as PermissionAction)}」动作（HTTP 200）。检查不会执行任何编辑或发布。`,
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      setCheckResult({
        action: checkAction,
        ok: false,
        detail:
          err instanceof Error
            ? err.message
            : `检查失败（HTTP ${status ?? "?"}）。`,
      });
    }
  };

  const runPermissionExplanation = async () => {
    if (!explainTarget || explainBusy) return;
    setExplainBusy(true);
    setExplainError(null);
    setExplainResult(null);
    try {
      const explanation = await perms.explainPermissions(
        currentProject.id,
        explainTarget,
        scopeQuery,
      );
      setExplainResult(explanation);
    } catch (err) {
      if (errorStatus(err) === 401) {
        setView(null);
        setExplainResult(null);
        setError(viewErrorFrom(err));
      } else {
        setExplainError(
          err instanceof Error ? err.message : "解释请求失败，请稍后重试。",
        );
      }
    } finally {
      setExplainBusy(false);
    }
  };

  const submitGrant = async (event: React.FormEvent) => {
    event.preventDefault();
    if (grantBusy) return;
    const target = grantTarget === "team" ? grantTeam.trim() : grantUser.trim();
    if (!target) return;
    setGrantBusy(true);
    setGrantError(null);
    setGrantErrorCode(null);
    try {
      const patch = {
        role: grantRole === "remove" ? null : grantRole,
        ...(grantMode !== "" && modeChoices.includes(grantMode)
          ? { mode: grantMode }
          : {}),
      };
      const tagged = await perms.updatePermissions(
        currentProject.id,
        grantTarget === "team"
          ? { ...patch, teamId: target }
          : { ...patch, userId: target },
        etag,
        scopeQuery,
      );
      setView(tagged.value);
      setEtag(tagged.etag);
      const targetDisplayName =
        grantTarget === "team"
          ? (teams.find((t) => t.teamId === target)?.name ?? target)
          : (userOptions.find((u) => u.userId === target)?.displayName ??
            target);
      flashFeedback(
        grantRole === "remove"
          ? `已移除 ${targetDisplayName} 在该作用域的直接${grantTarget === "team" ? "团队" : ""}授权（服务器已确认）。移除仅取消该来源，不剥夺其他直接或继承权限。`
          : `已将${grantTarget === "team" ? `团队 ${targetDisplayName}` : targetDisplayName} 的该作用域直接角色设为「${roleLabel(grantRole)}」（服务器已确认，permission generation 已失效并轮换）。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        setView(null);
        setExplainResult(null);
        setError(viewErrorFrom(err));
      } else {
        setGrantError(err instanceof Error ? err.message : String(err));
        const code = (err as { code?: string }).code;
        setGrantErrorCode(code ?? null);
        if (status === 412) {
          await load();
          flashFeedback(
            "权限表示已被并发修改，已重新加载最新数据，请核对后重试。",
          );
        }
      }
    } finally {
      setGrantBusy(false);
    }
  };

  if (loading && !view) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载有效权限"
      />
    );
  }

  if (error && !view) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开成员与权限"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
        secondaryAction={{
          label: "重新登录",
          onClick: () => {
            window.location.hash = "#/login";
          },
        }}
      />
    );
  }

  if (!view) return null;

  const scopeTitle =
    scope === "project"
      ? "项目作用域"
      : scope === "space"
        ? "空间作用域"
        : "文档作用域";

  return (
    <PageShell as="main">
      <PageHeader
        title="成员与权限"
        meta={<StatusBadge tone="neutral">{currentProject.code}</StatusBadge>}
        description={
          <>
            管理 {currentProject.name}
            项目内生产协同人员与角色职能。项目授权独立于发布站点读者鉴权；以下有效权限均为
            <span className="font-semibold text-foreground">
              服务器合成结果
            </span>
            ，角色标签单独不构成授权。
          </>
        }
      />

      {/* 项目成员名册（listProjectMembers，P7-T001） */}
      <Section
        title={
          <span className="inline-flex items-center gap-1.5">
            <ConsoleIcon name="group" size={16} className="text-primary" />
            项目成员名册
          </span>
        }
        description="有效项目角色 = 直接成员 ∪ 团队授权（取最高）；来源分列，移除直接授权不会删除团队继承。"
        actions={
          <StatusBadge tone="neutral">
            {roster.length} 人 · listProjectMembers
          </StatusBadge>
        }
        variant="flush"
      >
        {rosterError ? (
          <div className="p-4">
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>
                成员名册不可用：{rosterError}（可直接选择或输入目标授权）
              </AlertDescription>
            </Alert>
          </div>
        ) : roster.length === 0 ? (
          <AsyncState
            state="empty"
            variant="compact"
            icon="group"
            title="暂无可列出的项目成员"
            description="该项目暂无可列出的成员；团队授权仍可由下方表单直接写入。"
          />
        ) : (
          <ul className="max-h-64 divide-y divide-border overflow-y-auto">
            {roster.map((member) => (
              <li
                key={member.userId}
                className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {member.displayName}
                    </span>
                    {duplicateRosterNames.has(member.displayName.trim()) && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {shortIdentifierHint(member.userId)}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {member.sources.map((source, index) => (
                      <StatusBadge
                        key={`${source.kind}-${source.teamId ?? index}`}
                        tone={source.kind === "team" ? "info" : "neutral"}
                        className="px-2 py-0 text-[11px]"
                      >
                        {source.kind === "team"
                          ? `团队 ${source.teamName ?? source.teamId} · ${roleLabel(source.role)}`
                          : `直接 · ${roleLabel(source.role)}`}
                      </StatusBadge>
                    ))}
                  </div>
                </div>
                <StatusBadge tone={ROLE_TONE[member.role]} className="shrink-0">
                  {roleLabel(member.role)}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* P7-T002 目标成员有效权限解释（explainEffectivePermissions） */}
      <Section
        title={
          <span className="inline-flex items-center gap-1.5">
            <ConsoleIcon name="search" size={16} className="text-primary" />
            有效权限解释
          </span>
        }
        description="选择目标成员与当前作用域，由服务器解释“为什么拥有这些操作”。组织来源只表示准入，不产生项目角色。"
        actions={
          <span className="font-mono text-[11px] text-muted-foreground">
            explainEffectivePermissions
          </span>
        }
      >
        {rosterError ? (
          <Alert variant="destructive">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription>
              无法解释：成员名册不可用（{rosterError}）。
            </AlertDescription>
          </Alert>
        ) : roster.length === 0 ? (
          <AsyncState
            state="empty"
            variant="compact"
            icon="search"
            title="暂无可解释的项目成员"
            description="请先通过下方表单授予项目或空间角色。"
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="w-full sm:w-64">
                <FormField id="perm-explain-target" label="目标成员">
                  {(controlProps) => (
                    <Select
                      value={explainTarget || undefined}
                      onValueChange={setExplainTarget}
                      disabled={explainBusy}
                    >
                      <SelectTrigger
                        id={controlProps.id}
                        aria-label="选择要解释权限的成员"
                        className="w-full"
                      >
                        <SelectValue placeholder="选择成员…" />
                      </SelectTrigger>
                      <SelectContent>
                        {roster.map((member) => (
                          <SelectItem key={member.userId} value={member.userId}>
                            {rosterLabels.get(member.userId) ??
                              member.displayName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              </div>
              <span className="text-xs text-muted-foreground sm:pb-2">
                作用域：{scopeTitle}
                {scopeQuery.spaceId
                  ? ` · ${spaceNameById.get(scopeQuery.spaceId) ?? shortIdentifierHint(scopeQuery.spaceId)}`
                  : ""}
                {scopeQuery.documentId
                  ? ` · ${docTitleById.get(scopeQuery.documentId) ?? shortIdentifierHint(scopeQuery.documentId)}`
                  : ""}
              </span>
              <Button
                type="button"
                className="sm:ml-auto"
                loading={explainBusy}
                loadingText="解释中…"
                disabled={!explainTarget || explainBusy}
                onClick={() => void runPermissionExplanation()}
              >
                解释该成员
              </Button>
            </div>

            {explainError && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{explainError}</AlertDescription>
              </Alert>
            )}

            {explainResult && (
              <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-4">
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-secondary-foreground">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>
                      目标：
                      <span className="font-medium text-foreground">
                        {explainResult.displayName}
                      </span>
                    </span>
                    <CopyableId value={explainResult.userId} label="成员 ID" />
                  </span>
                  <span>
                    组织角色：{roleLabel(explainResult.organizationRole)}
                    <span className="ml-1 text-muted-foreground">
                      （仅准入，不产生项目操作）
                    </span>
                  </span>
                  <span>
                    生效项目角色：
                    <span className="font-medium text-foreground">
                      {explainResult.effectiveProjectRole
                        ? roleLabel(explainResult.effectiveProjectRole)
                        : "无"}
                    </span>
                  </span>
                </div>

                {explainResult.blockedReason && (
                  <Alert variant="warning" role="status">
                    <ConsoleIcon name="lock" size={16} />
                    <AlertDescription>
                      {blockedReasonLabel(explainResult.blockedReason)}
                    </AlertDescription>
                  </Alert>
                )}

                {explainResult.lastAdministrator && (
                  <Alert variant="destructive" role="status">
                    <ConsoleIcon name="shield" size={16} />
                    <AlertDescription>
                      该成员是最后一名有效项目管理员；服务器会拒绝移除或降级。
                    </AlertDescription>
                  </Alert>
                )}

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    权限来源
                  </div>
                  <ul className="flex flex-wrap gap-1.5">
                    {explainResult.sources.map((source, index) => {
                      const scopeLabel =
                        source.scope === "project" &&
                        source.scopeId === currentProject.id
                          ? currentProject.name
                          : source.scope === "space"
                            ? spaceNameById.get(source.scopeId)
                            : source.scope === "document"
                              ? docTitleById.get(source.scopeId)
                              : undefined;
                      return (
                        <li key={`${source.kind}-${source.scopeId}-${index}`}>
                          <StatusBadge
                            tone={
                              source.kind === "organization"
                                ? "neutral"
                                : source.kind === "team"
                                  ? "info"
                                  : "success"
                            }
                            className="gap-1 px-2 py-0.5 text-[11px]"
                          >
                            <span>{explainSourceLabel(source)}</span>
                            <span>
                              ·{" "}
                              {scopeLabel ??
                                shortIdentifierHint(source.scopeId)}
                            </span>
                            {source.kind !== "organization" && (
                              <span>· {roleLabel(source.role)}</span>
                            )}
                            {source.inherited && <span>· 继承</span>}
                          </StatusBadge>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs text-secondary-foreground">
                  <span>生效操作：</span>
                  {explainResult.effectiveActions.length === 0 ? (
                    <span className="text-muted-foreground">无</span>
                  ) : (
                    explainResult.effectiveActions.map((action) => (
                      <Badge
                        key={action}
                        variant="outline"
                        className="px-2 py-0 text-[11px]"
                      >
                        {actionLabel(action)}
                      </Badge>
                    ))
                  )}
                </div>

                {explainResult.directRole && (
                  <p className="text-[11px] text-muted-foreground">
                    当前作用域存在直接授权（
                    {roleLabel(explainResult.directRole)}
                    ）。移除直接授权只会取消该来源；团队继承和其他范围来源仍按服务器结果生效。
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </Section>

      {error && (
        <Alert variant="destructive">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{error.message}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void load()}
            >
              重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {feedback && (
        <Alert variant="success" role="status">
          <ConsoleIcon name="check_circle" size={16} />
          <AlertDescription>{feedback}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-3">
        {/* 左列：生效权限检查器与授权管理 */}
        <div className="space-y-5 xl:col-span-2">
          <Section
            title={
              <span className="inline-flex items-center gap-1.5">
                <ConsoleIcon
                  name="shield_person"
                  size={16}
                  className="text-primary"
                />
                生效权限检查器（当前主体）
              </span>
            }
          >
            <div className="space-y-4">
              <Tabs
                value={scopeLevel}
                onValueChange={(nextLevel) => {
                  const level = nextLevel as ScopeLevel;
                  setScopeLevel(level);
                  setGrantMode("");
                  setGrantError(null);
                  setGrantErrorCode(null);
                  setCheckResult(null);
                }}
              >
                <TabsList aria-label="权限作用域">
                  <TabsTrigger value="project">项目作用域</TabsTrigger>
                  <TabsTrigger value="space">空间作用域</TabsTrigger>
                  <TabsTrigger value="document">文档作用域</TabsTrigger>
                </TabsList>
                <TabsContent value="project" className="sr-only" />
                <TabsContent value="space" className="sr-only" />
                <TabsContent value="document" className="sr-only" />
              </Tabs>

              {(scopeLevel === "space" || scopeLevel === "document") && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <FormField
                    id="perm-space-id"
                    label="知识空间"
                    description={
                      scopeLevel === "document"
                        ? "可选：先选知识空间可缩小目标文档范围。"
                        : "选择要检查或配置直接授权的知识空间。"
                    }
                  >
                    {(controlProps) => (
                      <Combobox
                        id={controlProps.id}
                        aria-describedby={controlProps["aria-describedby"]}
                        options={spaceComboboxOptions}
                        value={spaceId}
                        onValueChange={(nextSpaceId) => {
                          setSpaceId(nextSpaceId);
                          if (
                            scopeLevel === "document" &&
                            nextSpaceId &&
                            documentId
                          ) {
                            const selectedDoc = availableDocuments.find(
                              (doc) => doc.id === documentId,
                            );
                            if (
                              selectedDoc &&
                              selectedDoc.spaceId !== nextSpaceId
                            ) {
                              setDocumentId("");
                            }
                          }
                        }}
                        allowClear
                        clearLabel="清除已选知识空间"
                        placeholder="选择知识空间（留空表示项目作用域）…"
                        searchPlaceholder="搜索知识空间…"
                        emptyText={
                          catalogLoading
                            ? "正在加载知识空间…"
                            : "暂无可用知识空间"
                        }
                        loading={catalogLoading}
                      />
                    )}
                  </FormField>

                  {scopeLevel === "document" && (
                    <FormField
                      id="perm-document-id"
                      label="目标文档"
                      description="选择要查询或配置权限的文档；跨作用域/不可见目标与缺失目标由服务器返回 404。"
                    >
                      {(controlProps) => (
                        <Combobox
                          id={controlProps.id}
                          aria-describedby={controlProps["aria-describedby"]}
                          options={documentComboboxOptions}
                          value={documentId}
                          onValueChange={(nextDocId) => {
                            setDocumentId(nextDocId);
                          }}
                          allowClear
                          clearLabel="清除已选文档"
                          placeholder="选择或搜索目标文档…"
                          searchPlaceholder="按文档标题搜索…"
                          emptyText={
                            catalogLoading
                              ? "正在加载文档目录…"
                              : catalogError
                                ? "文档目录不可用，请重试"
                                : "没有可选文档"
                          }
                          loading={catalogLoading}
                        />
                      )}
                    </FormField>
                  )}
                </div>
              )}

              {/* 生效视图 */}
              <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                    <span>{scopeTitle}</span>
                    {scope !== "project" && view.spaceId && (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
                        <span>
                          {spaceNameById.get(view.spaceId) ?? "知识空间"}
                        </span>
                        <CopyableId value={view.spaceId} label="空间 ID" />
                      </span>
                    )}
                    {scope === "document" && view.documentId && (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
                        <span>
                          {docTitleById.get(view.documentId) ?? "目标文档"}
                        </span>
                        <CopyableId value={view.documentId} label="文档 ID" />
                      </span>
                    )}
                  </div>
                  <StatusBadge
                    tone={
                      scope === "project"
                        ? "neutral"
                        : view.mode === "inherit"
                          ? "accent"
                          : "warning"
                    }
                  >
                    {scope === "project"
                      ? "模式固定：继承"
                      : `${scope === "space" ? "空间模式" : "文档模式"}：${modeLabel(view.mode)}`}
                  </StatusBadge>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] text-muted-foreground">
                    生效动作（服务器合成，已排序）
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {view.actions.length === 0 ? (
                      <span className="text-xs text-muted-foreground">
                        无任何生效动作（操作者自身直接授权已被移除的确认表示）。
                      </span>
                    ) : (
                      view.actions.map((action) => (
                        <StatusBadge
                          key={action}
                          tone={
                            ADMIN_ONLY_ACTIONS.includes(action)
                              ? "info"
                              : "neutral"
                          }
                          variant={
                            ADMIN_ONLY_ACTIONS.includes(action)
                              ? "info"
                              : "outline"
                          }
                          className="gap-1.5 px-2 py-0.5 text-[11px]"
                        >
                          <span>{actionLabel(action)}</span>
                          <span className="font-mono text-[10px]">
                            {action}
                          </span>
                        </StatusBadge>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] text-muted-foreground">
                    权限来源（scope / role / 直接或继承）
                  </p>
                  {view.sources.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      无适用来源。
                    </p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead>来源</TableHead>
                          <TableHead>范围 ID</TableHead>
                          <TableHead>角色</TableHead>
                          <TableHead>类型</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {view.sources.map((source) => (
                          <TableRow
                            key={`${source.scope}-${source.scopeId}-${source.role}`}
                          >
                            <TableCell className="text-foreground">
                              {sourceExplanation(source)}
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              <CopyableId
                                value={source.scopeId}
                                label="范围 ID"
                              />
                            </TableCell>
                            <TableCell>
                              <StatusBadge tone={ROLE_TONE[source.role]}>
                                {roleLabel(source.role)}
                              </StatusBadge>
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              {source.inherited ? "继承" : "直接"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </div>

              {/* 动作检查 */}
              <div className="space-y-2.5 border-t border-border pt-4">
                <p className="text-xs font-semibold text-foreground">
                  显式动作检查（GET ?action=；可见但不足 → 403）
                </p>
                <div className="flex flex-wrap items-end gap-2.5">
                  <div className="w-56">
                    <FormField id="perm-check-action" label="检查动作">
                      {(controlProps) => (
                        <Select
                          value={checkAction}
                          onValueChange={setCheckAction}
                        >
                          <SelectTrigger
                            id={controlProps.id}
                            size="sm"
                            className="w-full"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {MATRIX_ACTIONS.map((action) => (
                              <SelectItem key={action} value={action}>
                                {actionLabel(action)} ({action})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </FormField>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void runActionCheck()}
                  >
                    检查动作
                  </Button>
                </div>

                {checkResult && (
                  <Alert
                    variant={checkResult.ok ? "success" : "destructive"}
                    role="status"
                  >
                    <ConsoleIcon
                      name={checkResult.ok ? "check_circle" : "error"}
                      size={16}
                    />
                    <AlertDescription>{checkResult.detail}</AlertDescription>
                  </Alert>
                )}
              </div>
            </div>
          </Section>

          {/* 直接授权管理 */}
          <Section
            title={
              <span className="inline-flex items-center gap-1.5">
                <ConsoleIcon
                  name="verified_user"
                  size={16}
                  className="text-primary"
                />
                直接 / 团队授权管理（updatePermissions）
              </span>
            }
            description={
              <>
                设置或移除一个直接用户或团队授权，可同时显式切换作用域访问模式。团队授权是独立来源，移除直接授权不会删除团队继承；提交后由
                <span className="font-semibold text-foreground">
                  服务器判定权限
                </span>
                （403/409/412 如实反馈）；成功返回操作者更新后的自身生效视图。
              </>
            }
          >
            <form onSubmit={submitGrant} className="space-y-4">
              {grantError && (
                <Alert
                  variant={
                    grantErrorCode === "LAST_ADMINISTRATOR"
                      ? "warning"
                      : "destructive"
                  }
                >
                  <ConsoleIcon
                    name={
                      grantErrorCode === "LAST_ADMINISTRATOR"
                        ? "shield"
                        : "error"
                    }
                    size={16}
                  />
                  <AlertTitle>
                    {grantErrorCode === "LAST_ADMINISTRATOR"
                      ? "最后一名合资格项目管理员保护（409）"
                      : grantErrorCode === "ARCHIVED"
                        ? "归档冻结（409）"
                        : grantErrorCode === "FORBIDDEN"
                          ? "服务器拒绝（403）"
                          : "提交被拒绝"}
                  </AlertTitle>
                  <AlertDescription>{grantError}</AlertDescription>
                </Alert>
              )}

              {/* 上半部分：授权目标与直接角色，两列水平对齐 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div className="space-y-1.5">
                  <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
                    <Label
                      htmlFor={
                        grantTarget === "team"
                          ? "perm-grant-team"
                          : "perm-grant-user"
                      }
                      className="text-[13px] font-medium"
                    >
                      授权目标{" "}
                      <span aria-hidden="true" className="text-destructive">
                        *
                      </span>
                    </Label>
                    <RadioGroup
                      value={grantTarget}
                      onValueChange={(value) =>
                        setGrantTarget(value as "user" | "team")
                      }
                      aria-label="授权目标类型"
                      className="flex items-center gap-3"
                    >
                      <div className="flex items-center gap-1.5">
                        <RadioGroupItem value="user" id="perm-target-user" />
                        <Label
                          htmlFor="perm-target-user"
                          className="cursor-pointer text-xs font-normal"
                        >
                          用户
                        </Label>
                      </div>
                      <div
                        className={cn(
                          "flex items-center gap-1.5",
                          scope === "document" && "opacity-50",
                        )}
                        title={
                          scope === "document"
                            ? "文档作用域不接受团队授权（422 /teamId）"
                            : "团队授权是独立来源"
                        }
                      >
                        <RadioGroupItem
                          value="team"
                          id="perm-target-team"
                          disabled={scope === "document"}
                        />
                        <Label
                          htmlFor="perm-target-team"
                          className={cn(
                            "text-xs font-normal",
                            scope === "document"
                              ? "cursor-not-allowed"
                              : "cursor-pointer",
                          )}
                        >
                          团队
                        </Label>
                      </div>
                    </RadioGroup>
                  </div>

                  {grantTarget === "team" ? (
                    <Select
                      value={grantTeam || EMPTY_SELECT_SENTINEL}
                      onValueChange={(val) =>
                        setGrantTeam(val === EMPTY_SELECT_SENTINEL ? "" : val)
                      }
                      disabled={grantBusy}
                    >
                      <SelectTrigger id="perm-grant-team" className="w-full">
                        <SelectValue placeholder="选择组织团队…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={EMPTY_SELECT_SENTINEL}>
                          选择组织团队…
                        </SelectItem>
                        {teams.map((team) => (
                          <SelectItem key={team.teamId} value={team.teamId}>
                            {teamLabels.get(team.teamId) ?? team.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Select
                      value={grantUser || EMPTY_SELECT_SENTINEL}
                      onValueChange={(val) =>
                        setGrantUser(val === EMPTY_SELECT_SENTINEL ? "" : val)
                      }
                      disabled={grantBusy}
                    >
                      <SelectTrigger id="perm-grant-user" className="w-full">
                        <SelectValue placeholder="选择组织成员…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={EMPTY_SELECT_SENTINEL}>
                          选择组织成员…
                        </SelectItem>
                        {userOptions.map((member) => (
                          <SelectItem key={member.userId} value={member.userId}>
                            {member.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  <p className="text-xs text-muted-foreground">
                    {grantTarget === "team"
                      ? "团队授权独立计入项目/空间；文档作用域不支持团队。"
                      : "候选列表来自组织成员与当前项目成员名册。"}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="flex min-h-6 items-center">
                    <Label
                      htmlFor="perm-grant-role"
                      className="text-[13px] font-medium"
                    >
                      直接角色
                    </Label>
                  </div>
                  <Select
                    value={grantRole}
                    onValueChange={(val) =>
                      setGrantRole(val as "remove" | PermissionRole)
                    }
                    disabled={grantBusy}
                  >
                    <SelectTrigger id="perm-grant-role" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="remove">
                        移除直接授权（role=null）
                      </SelectItem>
                      {MATRIX_ROLES.map((role) => (
                        <SelectItem key={role} value={role}>
                          {roleLabel(role)}（{role}）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    仅四类默认角色；移除只取消直接授予，不剥夺适用继承。
                  </p>
                </div>
              </div>

              {/* 下半部分：作用域级访问模式 */}
              <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5 md:flex-row md:items-center">
                <div className="min-w-0">
                  <Label
                    htmlFor={
                      modeChoices.length > 0 ? "perm-grant-mode" : undefined
                    }
                    className="block text-[13px] font-medium"
                  >
                    当前{scopeTitle}访问模式（可选）
                  </Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {scope === "space"
                      ? "作用于整个空间而非单个目标：inherit（继承项目）/ restricted（受限）；不选择则保持当前模式。"
                      : scope === "document"
                        ? "作用于整个文档而非单个目标：inherit（继承）/ custom（仅文档直接授权，阻断普通成员上级继承）；不选择则保持当前模式。"
                        : "作用于项目范围本身；Project 模式固定为继承，不可经此操作更改（契约 422）。"}
                  </p>
                </div>
                <div className="w-full shrink-0 md:w-72">
                  {modeChoices.length > 0 ? (
                    <Select
                      value={grantMode || EMPTY_SELECT_SENTINEL}
                      onValueChange={(val) =>
                        setGrantMode(
                          val === EMPTY_SELECT_SENTINEL
                            ? ""
                            : (val as PermissionMode),
                        )
                      }
                      disabled={grantBusy}
                    >
                      <SelectTrigger id="perm-grant-mode" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={EMPTY_SELECT_SENTINEL}>
                          保持当前模式（不发送 mode）
                        </SelectItem>
                        {modeChoices.map((mode) => (
                          <SelectItem key={mode} value={mode}>
                            {modeLabel(mode)}（{mode}）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="flex min-h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground">
                      <ConsoleIcon name="lock" size={14} className="shrink-0" />
                      <span>项目范围模式固定为继承，不可更改</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button
                  type="submit"
                  loading={grantBusy}
                  loadingText="提交中…"
                  disabled={
                    grantBusy ||
                    (grantTarget === "team"
                      ? !grantTeam.trim()
                      : !grantUser.trim())
                  }
                >
                  <ConsoleIcon name="check" size={14} />
                  提交授权变更
                </Button>
                <span className="text-xs text-muted-foreground">
                  携带当前 If-Match 提交；缺头 428、过期 412、归档
                  409、最后管理员 409。
                </span>
              </div>
            </form>
          </Section>
        </div>

        {/* 右列：角色动作矩阵与原则 */}
        <div className="space-y-5">
          <Section
            title="角色与动作矩阵（ROLE-ACTION）"
            description="严格四类默认角色；构建/激活/回滚归项目管理员，不设第五角色。"
            footer={
              <p className="text-[11px] text-muted-foreground">
                矩阵为 ADR-010
                基准，服务器为唯一裁决者；此处仅作解释，不构成前端授权。
              </p>
            }
          >
            <div role="region" aria-label="项目授权表格">
              <Table className="min-w-[420px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>角色</TableHead>
                    {MATRIX_ACTIONS.map((action) => (
                      <TableHead key={action} className="px-2 text-center">
                        {actionLabel(action)}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {MATRIX_ROLES.map((role) => (
                    <TableRow key={role}>
                      <TableCell>
                        <StatusBadge tone={ROLE_TONE[role]}>
                          {roleLabel(role)}
                        </StatusBadge>
                      </TableCell>
                      {MATRIX_ACTIONS.map((action) => (
                        <TableCell
                          key={action}
                          className="px-2 text-center"
                          aria-label={`${roleLabel(role)} ${actionLabel(action)}：${actionsForRoleRow(role, action) ? "具备" : "不具备"}`}
                        >
                          {actionsForRoleRow(role, action) ? (
                            <span className="font-bold text-success-surface-foreground">
                              ✓
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Section>

          <Section
            title={
              <span className="inline-flex items-center gap-1.5">
                <ConsoleIcon
                  name="menu_book"
                  size={15}
                  className="text-primary"
                />
                关键权限隔离原则
              </span>
            }
            variant="muted"
          >
            <div className="space-y-2 text-xs leading-relaxed text-secondary-foreground">
              <p>
                <strong className="text-foreground">继承链：</strong>
                Project → Space（inherit/restricted）→
                Document（inherit/custom）；custom
                文档切断普通成员上级继承，仅按文档直接授权计算，项目管理员保留治理。
              </p>
              <p>
                <strong className="text-foreground">标签不是授权：</strong>
                Audience、Collection、负责人与组织角色均不参与权限计算；Collection
                不形成 ACL。
              </p>
              <p>
                <strong className="text-foreground">准入边界：</strong>
                组织成员身份 +
                显式项目成员身份；组织角色不自动进入项目。团队授权只取自同组织团队，团队成员须为组织成员，且不构成文档级
                ACL。
              </p>
              <p>
                <strong className="text-foreground">最后管理员保护：</strong>
                移除/降级最后一名合资格项目管理员被 409 拒绝，须先晋升替补。
              </p>
            </div>
          </Section>
        </div>
      </div>

      {/* 状态指示 footer */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {perms.demo ? (
          <>
            <StatusBadge tone="warning">● DEMO_FIXTURE</StatusBadge>
            <span>
              当前为离线演示数据（与真实 Core
              合成语义一致），可经「?demo=fixture」固定。
            </span>
          </>
        ) : (
          <span>
            已连接正式 Core API（OpenAPI 0.11.0：getPermissions /
            updatePermissions）。
          </span>
        )}
      </div>
    </PageShell>
  );
};

function actionsForRoleRow(role: PermissionRole, action: PermissionAction) {
  const row: Record<PermissionRole, PermissionAction[]> = {
    administrator: [
      "read",
      "edit",
      "submit_review",
      "approve",
      "manage_permissions",
      "manage_project",
      "build",
      "activate",
      "rollback",
    ],
    reviewer: ["read", "edit", "submit_review", "approve"],
    editor: ["read", "edit", "submit_review"],
    viewer: ["read"],
  };
  return row[role].includes(action);
}
