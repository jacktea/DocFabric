import type { FixturePermissionService } from "../../fixtures/services/permissionServiceFixture.ts";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Combobox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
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
  blockedReasonLabel,
  higherRole,
  HttpPermissionService,
  MATRIX_ACTIONS,
  MATRIX_ROLES,
  modeLabel,
  roleLabel,
  scopeKind,
} from "../../services/permissionService.ts";
import {
  HttpTeamService,
  type CoreProjectMember,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import {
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
  ConfirmAction,
  CopyableId,
  DataTable,
  DialogTitleWithHelp,
  FormField,
  ListPage,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
  TableRowActions,
  type ContextBannerProps,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import {
  buildDisambiguatedLabels,
  shortIdentifierHint,
} from "../patterns/patternHelpers.ts";
import { demoServices } from "../../services/demoServices.ts";

const EMPTY_SELECT_SENTINEL = "__EMPTY_SELECT_VALUE__";

const ROLE_TONE: Record<PermissionRole, StatusTone> = {
  administrator: "success",
  reviewer: "warning",
  editor: "info",
  viewer: "neutral",
};

const ROLE_DESCRIPTION: Record<PermissionRole, string> = {
  administrator: "项目全权治理：成员授权、项目管理及站点构建/激活/回滚",
  reviewer: "内容编校与审批：阅读、编辑、提审及批准修订",
  editor: "内容创作：阅读、编辑草稿及提交审核",
  viewer: "只读访问：查看项目内的知识空间与文档",
};

const ACTION_GROUPS: readonly {
  title: string;
  actions: readonly PermissionAction[];
}[] = [
  {
    title: "内容编校",
    actions: ["read", "edit", "submit_review", "approve"],
  },
  {
    title: "权限与项目管理",
    actions: ["manage_permissions", "manage_project"],
  },
  {
    title: "站点发布运营（仅项目管理员）",
    actions: ["build", "activate", "rollback"],
  },
];

const SCOPE_MODE_OPTIONS: Record<
  ScopeLevel,
  readonly {
    value: PermissionMode;
    label: string;
    badge: string;
    description: string;
  }[]
> = {
  space: [
    {
      value: "inherit",
      label: "继承项目权限",
      badge: "默认",
      description:
        "所有项目成员按其在项目中的角色自动获得访问权限，也可在下方为个别成员补充更高级别角色。",
    },
    {
      value: "restricted",
      label: "受限访问",
      badge: "仅授权成员",
      description:
        "普通项目成员无法自动进入该空间；仅项目管理员与下方明确授权的成员/团队可访问。",
    },
  ],
  document: [
    {
      value: "inherit",
      label: "继承上级权限",
      badge: "默认",
      description: "按照所属知识空间与项目的权限规则自动计算成员可执行操作。",
    },
    {
      value: "custom",
      label: "自定义权限",
      badge: "切断上级继承",
      description:
        "切断普通成员的项目与空间继承权限；仅项目管理员与下方明确授权的成员可访问本文档。",
    },
  ],
};

function orgRoleLabel(role: PermissionRole): string {
  if (role === "administrator") return "组织管理员";
  return roleLabel(role);
}

type MainTab = "members" | "scopes";
type ScopeLevel = "space" | "document";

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

interface TeamGrantSummary {
  teamId: string;
  teamName: string;
  role: PermissionRole;
  memberCount: number;
}

interface EditRoleTarget {
  kind: "user" | "team";
  id: string;
  name: string;
  currentDirectRole: PermissionRole | null;
  effectiveRole: PermissionRole;
  teamSummary: string[];
}

interface RemoveConfirmTarget {
  kind: "user" | "team";
  id: string;
  name: string;
  teamSummary: string[];
}

interface ExplainSubject {
  userId: string;
  displayName: string;
  scopeQuery: ScopeQuery;
  scopeTitle: string;
}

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

function highestRoleOfView(
  view: CorePermissionView | null,
): PermissionRole | null {
  if (!view) return null;
  let best: PermissionRole | null = null;
  for (const src of view.sources) {
    best = higherRole(best, src.role);
  }
  return best;
}

function scopeModeBadgeText(
  scope: "space" | "document",
  mode: PermissionMode,
): { label: string; tone: StatusTone } {
  if (scope === "space") {
    return mode === "restricted"
      ? { label: "受限访问（仅授权成员可见）", tone: "warning" }
      : { label: "继承项目权限", tone: "accent" };
  }
  return mode === "custom"
    ? { label: "自定义权限（仅文档直接授权可见）", tone: "warning" }
    : { label: "继承上级权限", tone: "accent" };
}

function formatExplainSourceLabel(
  source: CoreEffectivePermissionExplanation["sources"][number],
  projectName: string,
  spaceName?: string,
  docTitle?: string,
): string {
  if (source.kind === "organization") {
    return `组织准入（${orgRoleLabel(source.role)} · 仅后台准入，不授予项目权限）`;
  }
  if (source.kind === "team") {
    const scopeText =
      source.scope === "space"
        ? `空间「${spaceName ?? shortIdentifierHint(source.scopeId)}」`
        : `项目「${projectName}」`;
    return `团队「${source.teamName ?? shortIdentifierHint(source.teamId ?? source.scopeId)}」在${scopeText}${source.inherited ? "继承" : "授予"} · ${roleLabel(source.role)}`;
  }
  if (source.scope === "document") {
    return `文档「${docTitle ?? shortIdentifierHint(source.scopeId)}」直接授予 · ${roleLabel(source.role)}`;
  }
  if (source.scope === "space") {
    return `空间「${spaceName ?? shortIdentifierHint(source.scopeId)}」${source.inherited ? "继承" : "直接授予"} · ${roleLabel(source.role)}`;
  }
  return `项目「${projectName}」${source.inherited ? "继承" : "直接授予"} · ${roleLabel(source.role)}`;
}

export const MembersPermissionsView: React.FC<MembersPermissionsViewProps> = ({
  currentProject,
  service,
  demo = false,
}) => {
  const demoMode = demo;
  const perms = useMemo(
    () =>
      service ??
      (demoMode
        ? demoServices().permission()
        : new HttpPermissionService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? demoServices().team()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const orgMemberService = useMemo<OrganizationMemberService>(
    () =>
      demoMode
        ? demoServices().organizationMember({
            organizationId: currentProject.orgId,
          })
        : new HttpOrganizationMemberService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode, currentProject.orgId],
  );
  const documentCatalogService = useMemo<DocumentService | null>(
    () =>
      perms.demo
        ? null
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [perms, currentProject.id],
  );

  const fixtureSpaces = useMemo(
    () => (perms.demo ? (perms as FixturePermissionService).knownSpaces() : []),
    [perms],
  );
  const fixtureDocuments = useMemo(
    () =>
      perms.demo ? (perms as FixturePermissionService).knownDocuments() : [],
    [perms],
  );

  // 顶层视图与全局状态
  const [activeTab, setActiveTab] = useState<MainTab>("members");
  const [projectView, setProjectView] = useState<CorePermissionView | null>(
    null,
  );
  const [projectEtag, setProjectEtag] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [auxError, setAuxError] = useState<string | null>(null);

  // 项目成员名册、组织成员与团队
  const [roster, setRoster] = useState<CoreProjectMember[]>([]);
  const [orgMembers, setOrgMembers] = useState<CoreOrganizationMember[]>([]);
  const [teams, setTeams] = useState<CoreTeamSummary[]>([]);
  const [rosterLoading, setRosterLoading] = useState(true);
  const [rosterError, setRosterError] = useState<string | null>(null);

  // 成员表筛选
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | PermissionRole>("all");

  // 角色说明弹窗
  const [roleGuideOpen, setRoleGuideOpen] = useState(false);

  // 添加成员 / 团队弹窗
  const [addOpen, setAddOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<"user" | "team">("user");
  const [grantUser, setGrantUser] = useState("");
  const [grantTeam, setGrantTeam] = useState("");
  const [grantRole, setGrantRole] = useState<PermissionRole>("editor");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addErrorCode, setAddErrorCode] = useState<string | null>(null);

  // 行内修改角色弹窗
  const [editTarget, setEditTarget] = useState<EditRoleTarget | null>(null);
  const [editRoleValue, setEditRoleValue] = useState<PermissionRole>("editor");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editErrorCode, setEditErrorCode] = useState<string | null>(null);

  // 移除直接授权二次确认
  const [removeTarget, setRemoveTarget] = useState<RemoveConfirmTarget | null>(
    null,
  );
  const [removeBusy, setRemoveBusy] = useState(false);

  // 权限详情抽屉
  const [explainSubject, setExplainSubject] = useState<ExplainSubject | null>(
    null,
  );
  const [explainResult, setExplainResult] =
    useState<CoreEffectivePermissionExplanation | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  // Tab 2：空间与文档权限
  const [scopeLevel, setScopeLevel] = useState<ScopeLevel>("space");
  const [spaceId, setSpaceId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [liveSpaces, setLiveSpaces] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [liveDocuments, setLiveDocuments] = useState<
    { id: string; title: string; spaceId: string; spaceName: string }[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [scopeView, setScopeView] = useState<CorePermissionView | null>(null);
  const [scopeEtag, setScopeEtag] = useState("");
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeError, setScopeError] = useState<ViewError | null>(null);

  // 空间/文档访问模式独立配置状态与例外授权表单
  const [pendingScopeMode, setPendingScopeMode] =
    useState<PermissionMode>("inherit");
  const [scopeModeBusy, setScopeModeBusy] = useState(false);
  const [scopeModeError, setScopeModeError] = useState<string | null>(null);
  const [scopeGrantTarget, setScopeGrantTarget] = useState<"user" | "team">(
    "user",
  );
  const [scopeGrantUser, setScopeGrantUser] = useState("");
  const [scopeGrantTeam, setScopeGrantTeam] = useState("");
  const [scopeGrantRole, setScopeGrantRole] = useState<
    "remove" | PermissionRole
  >("editor");
  const [scopeBusy, setScopeBusy] = useState(false);
  const [scopeFormError, setScopeFormError] = useState<string | null>(null);
  const [scopeFormErrorCode, setScopeFormErrorCode] = useState<string | null>(
    null,
  );

  // 并发序号锁
  const loadSeqRef = useRef(0);
  const feedbackTimerRef = useRef<number | null>(null);
  const rosterSeqRef = useRef(0);
  const scopeSeqRef = useRef(0);
  const explainSeqRef = useRef(0);

  const clearPrivateState = useCallback(() => {
    setProjectView(null);
    setProjectEtag("");
    setScopeView(null);
    setScopeEtag("");
    setRoster([]);
    setTeams([]);
    setOrgMembers([]);
    setExplainResult(null);
    setExplainSubject(null);
  }, []);

  // 切换项目时重置全部本地状态
  useEffect(() => {
    setActiveTab("members");
    setScopeLevel("space");
    setSpaceId("");
    setDocumentId("");
    setSearch("");
    setRoleFilter("all");
    setError(null);
    setFeedback(null);
    setAddOpen(false);
    setEditTarget(null);
    setRemoveTarget(null);
    setScopeFormError(null);
    setScopeFormErrorCode(null);
    setExplainError(null);
    clearPrivateState();
  }, [currentProject.id, clearPrivateState]);

  const flashFeedback = useCallback((message: string) => {
    setFeedback(message);
    if (feedbackTimerRef.current !== null)
      window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback((cur) => (cur === message ? null : cur));
    }, 6000);
  }, []);
  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null)
        window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    },
    [],
  );

  // 加载项目级权限视图
  const loadProjectPermissions = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const tagged = await perms.getPermissions(currentProject.id, {});
      if (seq !== loadSeqRef.current) return;
      setProjectView(tagged.value);
      setProjectEtag(tagged.etag);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (errorStatus(err) === 401 || errorStatus(err) === 404) {
        clearPrivateState();
      } else {
        setProjectView(null);
        setProjectEtag("");
      }
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [perms, currentProject.id, clearPrivateState]);

  // 加载/刷新项目成员名册、团队及组织成员（游标完整读取，不固定 100 条）
  const reloadRoster = useCallback(async () => {
    const seq = ++rosterSeqRef.current;
    setRosterLoading(true);
    const readAll = async <T,>(
      fetch: (
        cursor: string | undefined,
      ) => Promise<{ items: T[]; nextCursor: string | null }>,
    ): Promise<T[]> => {
      const items: T[] = [];
      let cursor: string | undefined;
      do {
        const page = await fetch(cursor);
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    try {
      const [projectResult, orgResult] = await Promise.allSettled([
        Promise.all([
          readAll((cursor) =>
            teamService.listProjectMembers(currentProject.id, {
              limit: 100,
              cursor,
            }),
          ),
          readAll((cursor) =>
            teamService.listTeams(currentProject.orgId, {
              limit: 100,
              cursor,
            }),
          ),
        ]),
        readAll((cursor) =>
          orgMemberService.listMembers(currentProject.orgId, cursor, 100),
        ),
      ]);
      if (seq !== rosterSeqRef.current) return;
      if (projectResult.status === "fulfilled") {
        const [members, teams] = projectResult.value;
        setRoster(members);
        setTeams(teams);
        setRosterError(null);
      } else {
        const err = projectResult.reason;
        if (errorStatus(err) === 401 || errorStatus(err) === 404) {
          clearPrivateState();
        } else {
          setRoster([]);
          setTeams([]);
        }
        setRosterError(err instanceof Error ? err.message : String(err));
      }
      if (orgResult.status === "fulfilled") {
        setOrgMembers(orgResult.value);
      } else {
        setOrgMembers([]);
      }
    } finally {
      if (seq === rosterSeqRef.current) setRosterLoading(false);
    }
  }, [
    teamService,
    orgMemberService,
    currentProject.id,
    currentProject.orgId,
    clearPrivateState,
  ]);

  useEffect(() => {
    void loadProjectPermissions();
    void reloadRoster();
  }, [loadProjectPermissions, reloadRoster]);

  // 空间名表始终可用（权限来源可读名称映射）；完整文档目录只在
  // “权限范围”Tab 激活时读取，默认成员 Tab 不再无条件全量拉文档 (P8-T017)。
  useEffect(() => {
    if (!documentCatalogService) {
      setLiveSpaces([]);
      return;
    }
    const controller = new AbortController();
    void documentCatalogService
      .listSpaces(currentProject.id, controller.signal)
      .then((spaces) => {
        if (!controller.signal.aborted) {
          setAuxError(null);
          setLiveSpaces(spaces.map((s) => ({ id: s.id, name: s.name })));
        }
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setLiveSpaces([]);
        setAuxError(optionalLoadFailure(failure, "空间名称目录") ?? null);
      });
    return () => controller.abort();
  }, [documentCatalogService, currentProject.id]);

  useEffect(() => {
    if (!documentCatalogService || activeTab !== "scopes") {
      setLiveDocuments([]);
      setCatalogLoading(false);
      setCatalogError(null);
      return;
    }
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError(null);
    void documentCatalogService
      .listDocuments(currentProject.id, undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setLiveDocuments(
          result.documents.map((d) => ({
            id: d.id,
            title: d.title,
            spaceId: d.spaceId,
            spaceName: d.spaceName,
          })),
        );
        setCatalogLoading(false);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setLiveDocuments([]);
        setCatalogError(
          reason instanceof Error ? reason.message : "无法加载文档目录",
        );
        setCatalogLoading(false);
      });
    return () => controller.abort();
  }, [activeTab, documentCatalogService, currentProject.id]);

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

  // 用户候选项：组织成员 + 项目成员名册，避免重复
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
          suffix: "尚未加入项目",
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

  // 从成员来源聚合出“已授权项目团队”摘要
  const activeTeamGrants = useMemo<TeamGrantSummary[]>(() => {
    const map = new Map<string, TeamGrantSummary>();
    for (const member of roster) {
      for (const source of member.sources) {
        if (source.kind !== "team" || !source.teamId) continue;
        const existing = map.get(source.teamId);
        if (existing) {
          existing.memberCount += 1;
        } else {
          const teamInfo = teams.find((t) => t.teamId === source.teamId);
          map.set(source.teamId, {
            teamId: source.teamId,
            teamName: source.teamName ?? teamInfo?.name ?? source.teamId,
            role: source.role,
            memberCount: 1,
          });
        }
      }
    }
    return [...map.values()].sort((a, b) =>
      a.teamName.localeCompare(b.teamName, "zh-CN"),
    );
  }, [roster, teams]);

  // 成员过滤
  const filteredRoster = useMemo(() => {
    const q = search.trim().toLowerCase();
    return roster.filter((member) => {
      if (roleFilter !== "all" && member.role !== roleFilter) return false;
      if (!q) return true;
      const matchesName = member.displayName.toLowerCase().includes(q);
      const matchesTeam = member.sources.some(
        (s) =>
          s.kind === "team" &&
          (s.teamName ?? s.teamId ?? "").toLowerCase().includes(q),
      );
      return matchesName || matchesTeam;
    });
  }, [roster, search, roleFilter]);

  // Tab 2 选中空间或文档的查询参数
  const selectedScopeQuery: ScopeQuery | null = useMemo(() => {
    if (scopeLevel === "document") {
      return documentId.trim() ? { documentId: documentId.trim() } : null;
    }
    return spaceId.trim() ? { spaceId: spaceId.trim() } : null;
  }, [scopeLevel, spaceId, documentId]);

  const loadScopePermissions = useCallback(async () => {
    if (!selectedScopeQuery) {
      setScopeView(null);
      setScopeEtag("");
      setScopeError(null);
      setScopeLoading(false);
      return;
    }
    const seq = ++scopeSeqRef.current;
    setScopeLoading(true);
    setScopeError(null);
    try {
      const tagged = await perms.getPermissions(
        currentProject.id,
        selectedScopeQuery,
      );
      if (seq !== scopeSeqRef.current) return;
      setScopeView(tagged.value);
      setScopeEtag(tagged.etag);
      setPendingScopeMode(tagged.value.mode);
    } catch (err) {
      if (seq !== scopeSeqRef.current) return;
      if (errorStatus(err) === 401) {
        clearPrivateState();
      } else {
        setScopeView(null);
        setScopeEtag("");
      }
      setScopeError(viewErrorFrom(err));
    } finally {
      if (seq === scopeSeqRef.current) setScopeLoading(false);
    }
  }, [perms, currentProject.id, selectedScopeQuery, clearPrivateState]);

  useEffect(() => {
    if (scopeLevel === "document") setScopeGrantTarget("user");
  }, [scopeLevel]);

  useEffect(() => {
    setScopeModeError(null);
    setScopeFormError(null);
    setScopeFormErrorCode(null);
    void loadScopePermissions();
  }, [loadScopePermissions]);

  // 打开并查询成员权限详情抽屉
  const openExplainDrawer = useCallback(
    async (
      userId: string,
      displayName: string,
      query: ScopeQuery,
      scopeTitle: string,
    ) => {
      const seq = ++explainSeqRef.current;
      setExplainSubject({ userId, displayName, scopeQuery: query, scopeTitle });
      setExplainBusy(true);
      setExplainError(null);
      setExplainResult(null);
      try {
        const result = await perms.explainPermissions(
          currentProject.id,
          userId,
          query,
        );
        if (seq !== explainSeqRef.current) return;
        setExplainResult(result);
      } catch (err) {
        if (seq !== explainSeqRef.current) return;
        if (errorStatus(err) === 401) {
          clearPrivateState();
          setError(viewErrorFrom(err));
        } else {
          setExplainError(
            err instanceof Error
              ? err.message
              : "暂无法获取该成员的权限详情，请稍后重试。",
          );
        }
      } finally {
        if (seq === explainSeqRef.current) setExplainBusy(false);
      }
    },
    [perms, currentProject.id, clearPrivateState],
  );

  // 添加成员 / 团队提交
  const submitAddMember = async (event: React.FormEvent) => {
    event.preventDefault();
    if (addBusy) return;
    const targetId =
      grantTarget === "team" ? grantTeam.trim() : grantUser.trim();
    if (!targetId) return;
    setAddBusy(true);
    setAddError(null);
    setAddErrorCode(null);
    try {
      const tagged = await perms.updatePermissions(
        currentProject.id,
        grantTarget === "team"
          ? { teamId: targetId, role: grantRole }
          : { userId: targetId, role: grantRole },
        projectEtag,
        {},
      );
      setProjectView(tagged.value);
      setProjectEtag(tagged.etag);
      const targetName =
        grantTarget === "team"
          ? (teams.find((t) => t.teamId === targetId)?.name ?? targetId)
          : (userOptions.find((u) => u.userId === targetId)?.displayName ??
            targetId);
      setAddOpen(false);
      setGrantUser("");
      setGrantTeam("");
      await reloadRoster();
      flashFeedback(
        `已将${grantTarget === "team" ? `团队「${targetName}」` : targetName}设为「${roleLabel(grantRole)}」。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        clearPrivateState();
        setAddOpen(false);
        setError(viewErrorFrom(err));
      } else {
        setAddError(err instanceof Error ? err.message : String(err));
        setAddErrorCode((err as { code?: string }).code ?? null);
        if (status === 412) {
          await Promise.all([loadProjectPermissions(), reloadRoster()]);
        }
      }
    } finally {
      setAddBusy(false);
    }
  };

  // 行内修改角色提交
  const submitEditRole = async (event: React.FormEvent) => {
    event.preventDefault();
    if (editBusy || !editTarget) return;
    setEditBusy(true);
    setEditError(null);
    setEditErrorCode(null);
    try {
      const tagged = await perms.updatePermissions(
        currentProject.id,
        editTarget.kind === "team"
          ? { teamId: editTarget.id, role: editRoleValue }
          : { userId: editTarget.id, role: editRoleValue },
        projectEtag,
        {},
      );
      setProjectView(tagged.value);
      setProjectEtag(tagged.etag);
      const targetName = editTarget.name;
      const targetKind = editTarget.kind;
      setEditTarget(null);
      await reloadRoster();
      flashFeedback(
        `已更新${targetKind === "team" ? `团队「${targetName}」` : targetName}的项目角色为「${roleLabel(editRoleValue)}」。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        clearPrivateState();
        setEditTarget(null);
        setError(viewErrorFrom(err));
      } else {
        setEditError(err instanceof Error ? err.message : String(err));
        setEditErrorCode((err as { code?: string }).code ?? null);
        if (status === 412) {
          await Promise.all([loadProjectPermissions(), reloadRoster()]);
        }
      }
    } finally {
      setEditBusy(false);
    }
  };

  // 移除直接授权提交
  const confirmRemoveDirect = async () => {
    if (removeBusy || !removeTarget) return;
    setRemoveBusy(true);
    setError(null);
    try {
      const tagged = await perms.updatePermissions(
        currentProject.id,
        removeTarget.kind === "team"
          ? { teamId: removeTarget.id, role: null }
          : { userId: removeTarget.id, role: null },
        projectEtag,
        {},
      );
      setProjectView(tagged.value);
      setProjectEtag(tagged.etag);
      const removed = removeTarget;
      setRemoveTarget(null);
      await reloadRoster();
      flashFeedback(
        removed.kind === "team"
          ? `已移除团队「${removed.name}」在本项目的授权。`
          : removed.teamSummary.length > 0
            ? `已移除 ${removed.name} 的个人直接授权（其仍通过团队继承保留对应权限）。`
            : `已将 ${removed.name} 移出本项目。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      setRemoveTarget(null);
      if (status === 401 || status === 404) {
        clearPrivateState();
      } else if (status === 412) {
        await Promise.all([loadProjectPermissions(), reloadRoster()]);
      }
      setError(viewErrorFrom(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  // Tab 2：保存空间或文档的整体访问模式（独立提交，不绑定任何成员）
  const submitScopeMode = async () => {
    if (
      scopeModeBusy ||
      !selectedScopeQuery ||
      !scopeView ||
      pendingScopeMode === scopeView.mode
    ) {
      return;
    }
    const scope = scopeKind(selectedScopeQuery);
    setScopeModeBusy(true);
    setScopeModeError(null);
    try {
      const tagged = await perms.updatePermissions(
        currentProject.id,
        { mode: pendingScopeMode },
        scopeEtag,
        selectedScopeQuery,
      );
      setScopeView(tagged.value);
      setScopeEtag(tagged.etag);
      setPendingScopeMode(tagged.value.mode);
      flashFeedback(
        `已将${scope === "space" ? "空间" : "文档"}「${currentScopeTargetName}」的访问模式调整为「${modeLabel(tagged.value.mode)}」。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        clearPrivateState();
        setError(viewErrorFrom(err));
      } else {
        setScopeModeError(err instanceof Error ? err.message : String(err));
        if (status === 412) {
          await loadScopePermissions();
        }
      }
    } finally {
      setScopeModeBusy(false);
    }
  };

  // Tab 2：保存空间或文档内的单个成员/团队例外授权（仅调整该授权对象，不改变整体访问模式）
  const submitScopeGrant = async (event: React.FormEvent) => {
    event.preventDefault();
    if (scopeBusy || !selectedScopeQuery) return;
    const scope = scopeKind(selectedScopeQuery);
    const targetId =
      scopeGrantTarget === "team"
        ? scopeGrantTeam.trim()
        : scopeGrantUser.trim();
    if (!targetId) return;
    setScopeBusy(true);
    setScopeFormError(null);
    setScopeFormErrorCode(null);
    try {
      const role = scopeGrantRole === "remove" ? null : scopeGrantRole;
      const tagged = await perms.updatePermissions(
        currentProject.id,
        scopeGrantTarget === "team"
          ? { teamId: targetId, role }
          : { userId: targetId, role },
        scopeEtag,
        selectedScopeQuery,
      );
      setScopeView(tagged.value);
      setScopeEtag(tagged.etag);
      const targetName =
        scopeGrantTarget === "team"
          ? (teams.find((t) => t.teamId === targetId)?.name ?? targetId)
          : (userOptions.find((u) => u.userId === targetId)?.displayName ??
            targetId);
      flashFeedback(
        scopeGrantRole === "remove"
          ? `已移除 ${targetName} 在「${currentScopeTargetName}」的例外授权。`
          : `已将 ${targetName} 在${scope === "space" ? "空间" : "文档"}「${currentScopeTargetName}」的角色设为「${roleLabel(scopeGrantRole)}」。`,
      );
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        clearPrivateState();
        setError(viewErrorFrom(err));
      } else {
        setScopeFormError(err instanceof Error ? err.message : String(err));
        setScopeFormErrorCode((err as { code?: string }).code ?? null);
        if (status === 412) {
          await loadScopePermissions();
        }
      }
    } finally {
      setScopeBusy(false);
    }
  };

  if (loading && !projectView) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载项目成员与权限…"
      />
    );
  }

  if (error && !projectView) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开成员与权限"
        primaryAction={{
          label: "重试加载",
          onClick: () => {
            void loadProjectPermissions();
            void reloadRoster();
          },
        }}
        secondaryAction={{
          label: "重新登录",
          onClick: () => {
            window.location.hash = "#/login";
          },
        }}
      />
    );
  }

  if (!projectView) return null;

  const canManageProject = projectView.actions.includes("manage_permissions");
  const myProjectRole = highestRoleOfView(projectView);
  const currentScopeTargetName =
    scopeLevel === "space"
      ? (spaceNameById.get(spaceId) ?? "知识空间")
      : (docTitleById.get(documentId) ?? "目标文档");
  const canManageScope = Boolean(
    scopeView?.actions.includes("manage_permissions"),
  );

  const memberColumns: readonly DataTableColumn<CoreProjectMember>[] = useMemo<
    readonly DataTableColumn<CoreProjectMember>[]
  >(
    () => [
      {
        id: "member",
        header: "成员",
        cell: (member) => (
          <div className="flex items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground">
              <ConsoleIcon name="person" size={14} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-foreground">
                  {member.displayName}
                </span>
                {duplicateRosterNames.has(member.displayName.trim()) && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {shortIdentifierHint(member.userId)}
                  </span>
                )}
              </div>
            </div>
          </div>
        ),
      },
      {
        id: "role",
        header: "生效角色",
        cell: (member) => (
          <StatusBadge tone={ROLE_TONE[member.role]}>
            {roleLabel(member.role)}
          </StatusBadge>
        ),
      },
      {
        id: "sources",
        header: "授权来源",
        cell: (member) => (
          <div className="flex flex-wrap gap-1.5">
            {member.sources.map((source, index) => (
              <StatusBadge
                key={`${source.kind}-${source.teamId ?? index}`}
                tone={source.kind === "team" ? "info" : "neutral"}
                variant="outline"
                className="px-2 py-0 text-[11px]"
              >
                {source.kind === "team"
                  ? `团队：${source.teamName ?? shortIdentifierHint(source.teamId ?? "")} · ${roleLabel(source.role)}`
                  : `直接授权 · ${roleLabel(source.role)}`}
              </StatusBadge>
            ))}
          </div>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (member) => {
          const directSource = member.sources.find((s) => s.kind === "direct");
          const teamSummary = member.sources
            .filter((s) => s.kind === "team")
            .map(
              (s) =>
                `${s.teamName ?? shortIdentifierHint(s.teamId ?? "")}（${roleLabel(s.role)}）`,
            );
          if (!canManageProject) {
            return <TableRowActions />;
          }
          return (
            <TableRowActions
              inlineActions={[
                {
                  id: "explain",
                  label: "权限详情",
                  onClick: () =>
                    void openExplainDrawer(
                      member.userId,
                      member.displayName,
                      {},
                      "项目范围",
                    ),
                },
                {
                  id: "edit-role",
                  label: "修改角色",
                  onClick: () => {
                    setEditTarget({
                      kind: "user",
                      id: member.userId,
                      name: member.displayName,
                      currentDirectRole: directSource?.role ?? null,
                      effectiveRole: member.role,
                      teamSummary,
                    });
                    setEditRoleValue(directSource?.role ?? member.role);
                    setEditError(null);
                    setEditErrorCode(null);
                  },
                },
              ]}
              overflowAriaLabel={`更多操作：${member.displayName}`}
              overflowActions={
                directSource
                  ? [
                      {
                        id: "remove-grant",
                        label: teamSummary.length > 0 ? "移除直接授权" : "移除",
                        icon: "delete",
                        variant: "destructive",
                        onSelect: () =>
                          setRemoveTarget({
                            kind: "user",
                            id: member.userId,
                            name: member.displayName,
                            teamSummary,
                          }),
                      },
                    ]
                  : []
              }
            />
          );
        },
      },
    ],
    [canManageProject, duplicateRosterNames, openExplainDrawer],
  );

  const hasActiveMemberFilters = Boolean(search.trim()) || roleFilter !== "all";
  const contextBanners: ContextBannerProps[] = [];
  if (!canManageProject) {
    contextBanners.push({
      tone: "info",
      icon: "lock",
      title:
        "当前账号仅支持查看项目成员；如需添加成员或修改权限角色，请联系项目管理员。",
      "data-testid": "members-readonly-banner",
    });
  }
  if (error) {
    contextBanners.push({
      tone: "danger",
      icon: "error",
      title: error.message,
      "data-testid": "members-error-banner",
      actions: (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            void loadProjectPermissions();
            void reloadRoster();
          }}
        >
          重新加载
        </Button>
      ),
    });
  }
  if (auxError) {
    contextBanners.push({
      tone: "warning",
      icon: "warning",
      title: auxError,
      "data-testid": "members-aux-error-banner",
    });
  }
  if (feedback) {
    contextBanners.push({
      tone: "success",
      icon: "check_circle",
      title: feedback,
      "data-testid": "members-feedback-banner",
    });
  }

  return (
    <ListPage<MainTab>
      as="main"
      data-testid="members-permissions-view"
      header={{
        title: "成员与权限",
        meta: myProjectRole ? (
          <StatusBadge tone={ROLE_TONE[myProjectRole]}>
            我的角色：{roleLabel(myProjectRole)}
          </StatusBadge>
        ) : undefined,
        description: `管理 ${currentProject.name} 的项目成员、团队角色与知识空间访问权限。`,
        actions: (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRoleGuideOpen(true)}
            >
              <ConsoleIcon name="menu_book" size={14} />
              角色说明
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canManageProject}
              title={
                !canManageProject
                  ? "仅项目管理员可添加或调整项目成员"
                  : undefined
              }
              onClick={() => {
                setGrantTarget("user");
                setGrantUser("");
                setGrantTeam("");
                setGrantRole("editor");
                setAddError(null);
                setAddErrorCode(null);
                setAddOpen(true);
              }}
            >
              <ConsoleIcon name="person_add" size={14} />
              添加成员 / 团队
            </Button>
          </>
        ),
      }}
      contextBanner={contextBanners}
      viewTabs={{
        ariaLabel: "成员与权限分类",
        "data-testid": "members-view-tabs",
        activeView: activeTab,
        onChange: setActiveTab,
        items: [
          {
            id: "members",
            label: "项目成员",
            count: roster.length,
            testId: "members-tab-roster",
          },
          {
            id: "scopes",
            label: "空间与文档权限",
            testId: "members-tab-scopes",
          },
        ],
      }}
      filterToolbar={
        activeTab === "members"
          ? {
              searchValue: search,
              onSearchChange: setSearch,
              searchAriaLabel: "搜索项目成员或团队",
              searchPlaceholder: "按成员姓名或团队名称搜索…",
              hasActiveFilters: hasActiveMemberFilters,
              onReset: () => {
                setSearch("");
                setRoleFilter("all");
              },
              resetLabel: "清除筛选",
              filters: [
                {
                  id: "member-role-filter",
                  label: "按角色筛选",
                  value: roleFilter,
                  onChange: (value) =>
                    setRoleFilter(value as "all" | PermissionRole),
                  options: [
                    { value: "all", label: "全部角色" },
                    ...MATRIX_ROLES.map((role) => ({
                      value: role,
                      label: roleLabel(role),
                    })),
                  ],
                },
              ],
              trailing: (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={rosterLoading}
                  onClick={() => {
                    void loadProjectPermissions();
                    void reloadRoster();
                  }}
                >
                  <ConsoleIcon name="refresh" size={14} />
                  刷新
                </Button>
              ),
            }
          : undefined
      }
    >
      {activeTab === "members" ? (
        <div className="space-y-3.5">
          <Section
            title={
              <span className="inline-flex items-center gap-1.5">
                <ConsoleIcon name="group" size={16} className="text-primary" />
                项目成员
              </span>
            }
            description="成员最终角色取个人直接授权与所属团队授权中的最高级别；移除个人直接授权不会取消团队继承。"
            variant="flush"
          >
            <DataTable
              ariaLabel="项目成员列表"
              columns={memberColumns}
              rows={filteredRoster}
              getRowKey={(member) => member.userId}
              loading={rosterLoading && roster.length === 0}
              loadingLabel="正在加载项目成员…"
              error={rosterError ? viewErrorFrom(rosterError) : null}
              onRetry={() => void reloadRoster()}
              filtered={hasActiveMemberFilters && roster.length > 0}
              emptyTitle="暂无项目成员"
              emptyDescription="点击右上角「添加成员 / 团队」即可将组织成员或团队加入本项目。"
              emptyAction={
                canManageProject
                  ? {
                      label: "添加成员 / 团队",
                      onClick: () => {
                        setGrantTarget("user");
                        setAddOpen(true);
                      },
                    }
                  : undefined
              }
              noResultsTitle="没有匹配的成员"
              noResultsDescription="请尝试调整搜索关键字或角色筛选条件。"
              onResetFilters={() => {
                setSearch("");
                setRoleFilter("all");
              }}
            />
          </Section>

          {activeTeamGrants.length > 0 && (
            <Section
              title={
                <span className="inline-flex items-center gap-1.5">
                  <ConsoleIcon
                    name="verified_user"
                    size={16}
                    className="text-primary"
                  />
                  已授权团队（{activeTeamGrants.length}）
                </span>
              }
              description="团队成员在组织内调整后，项目访问权限将自动同步生效。"
              variant="flush"
            >
              <ul className="divide-y divide-border">
                {activeTeamGrants.map((teamGrant) => (
                  <li
                    key={teamGrant.teamId}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {teamGrant.teamName}
                        </span>
                        <StatusBadge tone={ROLE_TONE[teamGrant.role]}>
                          {roleLabel(teamGrant.role)}
                        </StatusBadge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        当前为 {teamGrant.memberCount} 位成员提供此角色权限
                      </p>
                    </div>
                    {canManageProject && (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setEditTarget({
                              kind: "team",
                              id: teamGrant.teamId,
                              name: teamGrant.teamName,
                              currentDirectRole: teamGrant.role,
                              effectiveRole: teamGrant.role,
                              teamSummary: [],
                            });
                            setEditRoleValue(teamGrant.role);
                            setEditError(null);
                            setEditErrorCode(null);
                          }}
                        >
                          修改角色
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="text-destructive hover:text-destructive"
                          onClick={() =>
                            setRemoveTarget({
                              kind: "team",
                              id: teamGrant.teamId,
                              name: teamGrant.teamName,
                              teamSummary: [],
                            })
                          }
                        >
                          移除团队
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          <Section
            title="空间与文档权限覆盖"
            description="默认情况下，知识空间和文档自动继承项目角色。如需将某个空间设为受限，或为单篇文档配置例外权限，请先选择目标。"
          >
            <div className="space-y-4">
              <RadioGroup
                value={scopeLevel}
                onValueChange={(val) => setScopeLevel(val as ScopeLevel)}
                aria-label="选择权限配置范围"
                className="flex flex-wrap items-center gap-4"
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="space" id="scope-level-space" />
                  <Label
                    htmlFor="scope-level-space"
                    className="cursor-pointer text-sm font-medium"
                  >
                    知识空间权限
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="document" id="scope-level-document" />
                  <Label
                    htmlFor="scope-level-document"
                    className="cursor-pointer text-sm font-medium"
                  >
                    单篇文档权限
                  </Label>
                </div>
              </RadioGroup>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <FormField
                  id="perm-space-id"
                  label="知识空间"
                  description={
                    scopeLevel === "document"
                      ? "可选：先选知识空间以缩小文档列表范围。"
                      : "选择要设置访问模式或例外授权的知识空间。"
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
                      placeholder="请选择知识空间…"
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
                    description="选择需要单独控制访问模式或例外成员权限的文档。"
                  >
                    {(controlProps) => (
                      <Combobox
                        id={controlProps.id}
                        aria-describedby={controlProps["aria-describedby"]}
                        options={documentComboboxOptions}
                        value={documentId}
                        onValueChange={(nextDocId) => setDocumentId(nextDocId)}
                        allowClear
                        clearLabel="清除已选文档"
                        placeholder="请搜索并选择目标文档…"
                        searchPlaceholder="按文档标题搜索…"
                        emptyText={
                          catalogLoading
                            ? "正在加载文档目录…"
                            : catalogError
                              ? "文档目录暂不可用，请稍后重试"
                              : "没有可选文档"
                        }
                        loading={catalogLoading}
                      />
                    )}
                  </FormField>
                )}
              </div>
            </div>
          </Section>

          {!selectedScopeQuery ? (
            <AsyncState
              state="empty"
              variant="compact"
              icon="shield"
              title={
                scopeLevel === "space"
                  ? "请先选择一个知识空间"
                  : "请先选择一篇目标文档"
              }
              description="选中目标后，即可调整其访问模式、单独授权成员，或排查具体成员在此范围的生效权限。"
            />
          ) : scopeLoading && !scopeView ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在读取目标范围权限配置…"
            />
          ) : scopeError && !scopeView ? (
            <AsyncState
              state="error"
              variant="compact"
              error={scopeError}
              title="无法读取该目标的权限配置"
              primaryAction={{
                label: "重试加载",
                onClick: () => void loadScopePermissions(),
              }}
            />
          ) : scopeView ? (
            <div className="space-y-3.5">
              {/* 目标抬头 */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 sm:px-5">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <ConsoleIcon
                    name={scopeLevel === "space" ? "folder" : "article"}
                    size={16}
                    className="shrink-0 text-primary"
                  />
                  <span className="font-semibold text-foreground">
                    {currentScopeTargetName}
                  </span>
                  <CopyableId
                    value={
                      scopeLevel === "document"
                        ? (scopeView.documentId ?? documentId)
                        : (scopeView.spaceId ?? spaceId)
                    }
                    label={scopeLevel === "document" ? "文档 ID" : "空间 ID"}
                    truncate={{ head: 8, tail: 4 }}
                  />
                </div>
                <StatusBadge
                  tone={scopeModeBadgeText(scopeLevel, scopeView.mode).tone}
                >
                  {scopeModeBadgeText(scopeLevel, scopeView.mode).label}
                </StatusBadge>
              </div>

              {/* 区块 1：整体访问模式（作用于整个空间或整篇文档，与个人授权无关） */}
              <Section
                title={
                  scopeLevel === "space"
                    ? `空间访问模式（作用于整个空间「${currentScopeTargetName}」）`
                    : `文档访问模式（作用于整篇文档「${currentScopeTargetName}」）`
                }
                description={
                  scopeLevel === "space"
                    ? "此设置决定整个空间对普通项目成员的基础可见性，不针对单个成员。"
                    : "此设置决定整篇文档是否继承上级权限，不针对单个成员。"
                }
              >
                {scopeModeError && (
                  <Alert variant="destructive" className="mb-4">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription>{scopeModeError}</AlertDescription>
                  </Alert>
                )}

                <RadioGroup
                  value={pendingScopeMode}
                  onValueChange={(val) => {
                    if (canManageScope && !scopeModeBusy) {
                      setPendingScopeMode(val as PermissionMode);
                      setScopeModeError(null);
                    }
                  }}
                  aria-label="选择访问模式"
                  className="grid gap-3 sm:grid-cols-2"
                >
                  {SCOPE_MODE_OPTIONS[scopeLevel].map((option) => {
                    const selected = pendingScopeMode === option.value;
                    const savedActive = scopeView.mode === option.value;
                    const inputId = `scope-mode-card-${scopeLevel}-${option.value}`;
                    return (
                      <Label
                        key={option.value}
                        htmlFor={inputId}
                        className={cn(
                          "flex flex-col items-stretch gap-0 rounded-xl border p-4 font-normal transition-colors",
                          canManageScope && !scopeModeBusy
                            ? "cursor-pointer hover:border-primary/40"
                            : "cursor-not-allowed opacity-75",
                          selected
                            ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                            : "border-border bg-surface",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <RadioGroupItem
                              id={inputId}
                              value={option.value}
                              disabled={!canManageScope || scopeModeBusy}
                            />
                            <span className="text-sm font-semibold text-foreground">
                              {option.label}
                            </span>
                            <StatusBadge
                              tone={
                                option.value === "inherit"
                                  ? "neutral"
                                  : "warning"
                              }
                              variant="outline"
                              className="px-2 py-0 text-[11px]"
                            >
                              {option.badge}
                            </StatusBadge>
                          </div>
                          {savedActive && (
                            <StatusBadge tone="accent">当前生效</StatusBadge>
                          )}
                        </div>
                        <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                          {option.description}
                        </p>
                      </Label>
                    );
                  })}
                </RadioGroup>

                {!canManageScope ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    仅项目管理员可修改此
                    {scopeLevel === "space" ? "空间" : "文档"}的访问模式。
                  </p>
                ) : pendingScopeMode !== scopeView.mode ? (
                  <div className="mt-4 flex flex-wrap items-center gap-2.5">
                    <Button
                      type="button"
                      size="sm"
                      loading={scopeModeBusy}
                      loadingText="保存中…"
                      disabled={scopeModeBusy}
                      onClick={() => void submitScopeMode()}
                    >
                      <ConsoleIcon name="check" size={14} />
                      保存访问模式
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={scopeModeBusy}
                      onClick={() => {
                        setPendingScopeMode(scopeView.mode);
                        setScopeModeError(null);
                      }}
                    >
                      取消
                    </Button>
                  </div>
                ) : null}
              </Section>

              {/* 区块 2：成员与团队例外授权（仅作用于下方选中的单个成员或团队） */}
              <Section
                title="成员与团队例外授权"
                description={
                  scopeLevel === "space"
                    ? `仅作用于下方选中的单个成员或团队，调整其在空间「${currentScopeTargetName}」内的例外角色；不影响上方空间访问模式。`
                    : `仅作用于下方选中的单个成员，调整其在文档「${currentScopeTargetName}」内的例外角色；不影响上方文档访问模式。`
                }
              >
                {!canManageScope ? (
                  <Alert role="status">
                    <ConsoleIcon name="lock" size={16} />
                    <AlertDescription>
                      你在此{scopeLevel === "space" ? "空间" : "文档"}
                      仅具备只读权限，无法修改例外授权。
                    </AlertDescription>
                  </Alert>
                ) : (
                  <form onSubmit={submitScopeGrant} className="space-y-4">
                    {scopeFormError && (
                      <Alert
                        variant={
                          scopeFormErrorCode === "LAST_ADMINISTRATOR"
                            ? "warning"
                            : "destructive"
                        }
                      >
                        <ConsoleIcon
                          name={
                            scopeFormErrorCode === "LAST_ADMINISTRATOR"
                              ? "shield"
                              : "error"
                          }
                          size={16}
                        />
                        <AlertTitle>
                          {scopeFormErrorCode === "ARCHIVED"
                            ? "目标已归档，无法修改"
                            : scopeFormErrorCode === "FORBIDDEN"
                              ? "无权限执行此更改"
                              : "保存失败"}
                        </AlertTitle>
                        <AlertDescription>{scopeFormError}</AlertDescription>
                      </Alert>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                      <div className="space-y-1.5">
                        <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
                          <Label
                            htmlFor={
                              scopeGrantTarget === "team"
                                ? "scope-grant-team"
                                : "scope-grant-user"
                            }
                            className="text-[13px] font-medium"
                          >
                            授权对象{" "}
                            <span
                              aria-hidden="true"
                              className="text-destructive"
                            >
                              *
                            </span>
                          </Label>
                          <RadioGroup
                            value={scopeGrantTarget}
                            onValueChange={(value) =>
                              setScopeGrantTarget(value as "user" | "team")
                            }
                            aria-label="范围授权对象类型"
                            className="flex items-center gap-3"
                          >
                            <div className="flex items-center gap-1.5">
                              <RadioGroupItem
                                value="user"
                                id="scope-target-user"
                              />
                              <Label
                                htmlFor="scope-target-user"
                                className="cursor-pointer text-xs font-normal"
                              >
                                成员
                              </Label>
                            </div>
                            <div
                              className={cn(
                                "flex items-center gap-1.5",
                                scopeLevel === "document" && "opacity-50",
                              )}
                              title={
                                scopeLevel === "document"
                                  ? "文档级权限仅支持授予个人成员"
                                  : "为整个团队授予此空间权限"
                              }
                            >
                              <RadioGroupItem
                                value="team"
                                id="scope-target-team"
                                disabled={scopeLevel === "document"}
                              />
                              <Label
                                htmlFor="scope-target-team"
                                className={cn(
                                  "text-xs font-normal",
                                  scopeLevel === "document"
                                    ? "cursor-not-allowed"
                                    : "cursor-pointer",
                                )}
                              >
                                团队
                              </Label>
                            </div>
                          </RadioGroup>
                        </div>

                        {scopeGrantTarget === "team" ? (
                          <Select
                            value={scopeGrantTeam || EMPTY_SELECT_SENTINEL}
                            onValueChange={(val) =>
                              setScopeGrantTeam(
                                val === EMPTY_SELECT_SENTINEL ? "" : val,
                              )
                            }
                            disabled={scopeBusy}
                          >
                            <SelectTrigger
                              id="scope-grant-team"
                              className="w-full"
                            >
                              <SelectValue placeholder="选择组织团队…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={EMPTY_SELECT_SENTINEL}>
                                选择组织团队…
                              </SelectItem>
                              {teams.map((team) => (
                                <SelectItem
                                  key={team.teamId}
                                  value={team.teamId}
                                >
                                  {teamLabels.get(team.teamId) ?? team.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Select
                            value={scopeGrantUser || EMPTY_SELECT_SENTINEL}
                            onValueChange={(val) =>
                              setScopeGrantUser(
                                val === EMPTY_SELECT_SENTINEL ? "" : val,
                              )
                            }
                            disabled={scopeBusy}
                          >
                            <SelectTrigger
                              id="scope-grant-user"
                              className="w-full"
                            >
                              <SelectValue placeholder="选择项目成员…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={EMPTY_SELECT_SENTINEL}>
                                选择项目成员…
                              </SelectItem>
                              {userOptions.map((member) => (
                                <SelectItem
                                  key={member.userId}
                                  value={member.userId}
                                >
                                  {member.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {scopeLevel === "document"
                            ? "文档级例外授权仅支持授予已有项目成员。"
                            : "空间例外授权可授予已有项目成员或组织团队。"}
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex min-h-6 items-center">
                          <Label
                            htmlFor="scope-grant-role"
                            className="text-[13px] font-medium"
                          >
                            在此{scopeLevel === "space" ? "空间" : "文档"}的角色
                          </Label>
                        </div>
                        <Select
                          value={scopeGrantRole}
                          onValueChange={(val) =>
                            setScopeGrantRole(val as "remove" | PermissionRole)
                          }
                          disabled={scopeBusy}
                        >
                          <SelectTrigger
                            id="scope-grant-role"
                            className="w-full"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="remove">
                              移除此{scopeLevel === "space" ? "空间" : "文档"}
                              的单独授权
                            </SelectItem>
                            {MATRIX_ROLES.map((role) => (
                              <SelectItem key={role} value={role}>
                                {roleLabel(role)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">
                          移除仅取消该{scopeLevel === "space" ? "空间" : "文档"}
                          的单独授权，不影响上级继承或团队角色。
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      <Button
                        type="submit"
                        loading={scopeBusy}
                        loadingText="保存中…"
                        disabled={
                          scopeBusy ||
                          (scopeGrantTarget === "team"
                            ? !scopeGrantTeam.trim()
                            : !scopeGrantUser.trim())
                        }
                      >
                        <ConsoleIcon name="check" size={14} />
                        保存成员授权
                      </Button>
                      {scopeGrantTarget === "user" && scopeGrantUser.trim() && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={scopeBusy}
                          onClick={() => {
                            const uid = scopeGrantUser.trim();
                            const targetName =
                              userOptions.find((u) => u.userId === uid)
                                ?.displayName ?? uid;
                            if (!selectedScopeQuery) return;
                            void openExplainDrawer(
                              uid,
                              targetName,
                              selectedScopeQuery,
                              `${scopeLevel === "space" ? "空间" : "文档"}：${currentScopeTargetName}`,
                            );
                          }}
                        >
                          <ConsoleIcon name="search" size={14} />
                          查看该成员当前权限
                        </Button>
                      )}
                    </div>
                  </form>
                )}
              </Section>
            </div>
          ) : null}
        </div>
      )}

      {perms.demo && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusBadge tone="warning">● 离线演示数据</StatusBadge>
          <span>当前为离线演示环境，权限改动仅在本地会话内生效。</span>
        </div>
      )}

      {/* 弹窗 1：添加项目成员 / 团队 */}
      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          if (!addBusy) setAddOpen(open);
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!addBusy}
          aria-describedby={undefined}
        >
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitleWithHelp
              help={`将同组织内的成员或团队加入「${currentProject.name}」并分配默认角色。`}
            >
              添加项目成员或团队
            </DialogTitleWithHelp>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={submitAddMember}
          >
            <DialogBody>
              {addError && (
                <Alert
                  variant={
                    addErrorCode === "LAST_ADMINISTRATOR"
                      ? "warning"
                      : "destructive"
                  }
                >
                  <ConsoleIcon
                    name={
                      addErrorCode === "LAST_ADMINISTRATOR" ? "shield" : "error"
                    }
                    size={16}
                  />
                  <AlertTitle>
                    {addErrorCode === "LAST_ADMINISTRATOR"
                      ? "最后一名项目管理员不可移除或降级"
                      : addErrorCode === "ARCHIVED"
                        ? "项目已归档，无法修改成员"
                        : "添加失败"}
                  </AlertTitle>
                  <AlertDescription>{addError}</AlertDescription>
                </Alert>
              )}

              <div className="space-y-2">
                <Label className="text-[13px] font-medium">授权对象类型</Label>
                <RadioGroup
                  value={grantTarget}
                  onValueChange={(value) =>
                    setGrantTarget(value as "user" | "team")
                  }
                  aria-label="授权目标类型"
                  className="flex items-center gap-4"
                >
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem value="user" id="perm-target-user" />
                    <Label
                      htmlFor="perm-target-user"
                      className="cursor-pointer text-sm font-normal"
                    >
                      组织成员
                    </Label>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem value="team" id="perm-target-team" />
                    <Label
                      htmlFor="perm-target-team"
                      className="cursor-pointer text-sm font-normal"
                    >
                      组织团队
                    </Label>
                  </div>
                </RadioGroup>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div className="space-y-1.5">
                  <Label
                    htmlFor={
                      grantTarget === "team"
                        ? "perm-grant-team"
                        : "perm-grant-user"
                    }
                    className="text-[13px] font-medium"
                  >
                    {grantTarget === "team" ? "选择团队" : "选择成员"}{" "}
                    <span aria-hidden="true" className="text-destructive">
                      *
                    </span>
                  </Label>
                  {grantTarget === "team" ? (
                    <Select
                      value={grantTeam || EMPTY_SELECT_SENTINEL}
                      onValueChange={(val) =>
                        setGrantTeam(val === EMPTY_SELECT_SENTINEL ? "" : val)
                      }
                      disabled={addBusy}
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
                      disabled={addBusy}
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
                </div>

                <div className="space-y-1.5">
                  <Label
                    htmlFor="perm-grant-role"
                    className="text-[13px] font-medium"
                  >
                    项目角色
                  </Label>
                  <Select
                    value={grantRole}
                    onValueChange={(val) => setGrantRole(val as PermissionRole)}
                    disabled={addBusy}
                  >
                    <SelectTrigger id="perm-grant-role" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MATRIX_ROLES.map((role) => (
                        <SelectItem key={role} value={role}>
                          {roleLabel(role)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                <strong className="text-foreground">
                  {roleLabel(grantRole)}：
                </strong>
                {ROLE_DESCRIPTION[grantRole]}
              </p>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={addBusy}
                onClick={() => setAddOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                loading={addBusy}
                loadingText="提交中…"
                disabled={
                  addBusy ||
                  (grantTarget === "team"
                    ? !grantTeam.trim()
                    : !grantUser.trim())
                }
              >
                确认添加
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 弹窗 2：修改成员或团队角色 */}
      <Dialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open && !editBusy) setEditTarget(null);
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!editBusy}
          aria-describedby={undefined}
        >
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitleWithHelp
              help={`调整「${editTarget?.name}」在当前项目中的直接授予角色。`}
            >
              修改{editTarget?.kind === "team" ? "团队" : "成员"}角色
            </DialogTitleWithHelp>
          </DialogHeader>
          {editTarget && (
            <form
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              onSubmit={submitEditRole}
            >
              <DialogBody>
                {editError && (
                  <Alert
                    variant={
                      editErrorCode === "LAST_ADMINISTRATOR"
                        ? "warning"
                        : "destructive"
                    }
                  >
                    <ConsoleIcon
                      name={
                        editErrorCode === "LAST_ADMINISTRATOR"
                          ? "shield"
                          : "error"
                      }
                      size={16}
                    />
                    <AlertTitle>
                      {editErrorCode === "LAST_ADMINISTRATOR"
                        ? "最后一名项目管理员保护"
                        : "更新失败"}
                    </AlertTitle>
                    <AlertDescription>{editError}</AlertDescription>
                  </Alert>
                )}

                {editTarget.kind === "user" &&
                  editTarget.teamSummary.length > 0 && (
                    <Alert role="status">
                      <ConsoleIcon name="info" size={16} />
                      <AlertDescription>
                        {editTarget.currentDirectRole
                          ? `该成员当前同时通过团队 ${editTarget.teamSummary.join("、")} 继承角色，最终生效角色取最高值。`
                          : `该成员目前仅通过团队 ${editTarget.teamSummary.join("、")} 继承「${roleLabel(editTarget.effectiveRole)}」；保存后将新增一条个人直接授权。`}
                      </AlertDescription>
                    </Alert>
                  )}

                <FormField id="perm-edit-role" label="目标角色">
                  {(controlProps) => (
                    <Select
                      value={editRoleValue}
                      onValueChange={(val) =>
                        setEditRoleValue(val as PermissionRole)
                      }
                      disabled={editBusy}
                    >
                      <SelectTrigger id={controlProps.id} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MATRIX_ROLES.map((role) => (
                          <SelectItem key={role} value={role}>
                            {roleLabel(role)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>

                <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                  <strong className="text-foreground">
                    {roleLabel(editRoleValue)}：
                  </strong>
                  {ROLE_DESCRIPTION[editRoleValue]}
                </p>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={editBusy}
                  onClick={() => setEditTarget(null)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  loading={editBusy}
                  loadingText="保存中…"
                  disabled={editBusy}
                >
                  保存角色
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* 弹窗 3：移除直接授权二次确认 */}
      <ConfirmAction
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open && !removeBusy) setRemoveTarget(null);
        }}
        title={
          removeTarget?.kind === "team"
            ? `移除团队「${removeTarget.name}」的项目授权？`
            : removeTarget && removeTarget.teamSummary.length > 0
              ? `移除 ${removeTarget.name} 的个人直接授权？`
              : `将 ${removeTarget?.name ?? ""} 移出当前项目？`
        }
        description={
          removeTarget?.kind === "team"
            ? "移除后，通过该团队获得本项目角色的成员将失去团队继承权限（若另有个人直接授权则仍保留）。"
            : removeTarget && removeTarget.teamSummary.length > 0
              ? `移除个人直接授权后，${removeTarget.name} 仍会通过团队 ${removeTarget.teamSummary.join("、")} 保留对应权限。`
              : `移除后，${removeTarget?.name ?? "该成员"} 将无法继续访问「${currentProject.name}」的项目内容。`
        }
        confirmLabel={
          removeTarget?.kind === "team" ? "确认移除团队" : "确认移除"
        }
        confirming={removeBusy}
        onConfirm={() => void confirmRemoveDirect()}
      />

      {/* 弹窗 4：角色权限说明 */}
      <Dialog open={roleGuideOpen} onOpenChange={setRoleGuideOpen}>
        <DialogContent layout="panel" size="xl" aria-describedby={undefined}>
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitleWithHelp help="项目内置四类固定角色。知识空间和文档默认继承项目角色，也可在「空间与文档权限」中单独收窄。">
              项目角色与权限说明
            </DialogTitleWithHelp>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div
              role="region"
              aria-label="项目角色与可执行操作对照表"
              tabIndex={0}
              className="overflow-x-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
            >
              <Table className="min-w-[540px]">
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

            <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-xs leading-relaxed text-secondary-foreground">
              <p>
                <strong className="text-foreground">1. 权限继承规则：</strong>
                项目权限会自动向下继承到知识空间和文档；若将知识空间设为「受限访问」或将文档设为「自定义权限」，普通成员的上级继承会被阻断，仅项目管理员与该范围明确授权的成员可访问。
              </p>
              <p>
                <strong className="text-foreground">
                  2. 组织角色与项目权限隔离：
                </strong>
                组织成员身份仅代表允许进入后台工作区，不会自动授予任何项目的读写权限；成员必须由项目管理员显式加入项目或通过已授权的团队进入。
              </p>
              <p>
                <strong className="text-foreground">
                  3. 发布与站点运营边界：
                </strong>
                发布站点的构建、激活、回滚仅项目管理员和站点负责人可执行；文档的「受众分类（Audience）」仅用于内容标识，不充当权限控制。
              </p>
              <p>
                <strong className="text-foreground">4. 最后管理员保护：</strong>
                每个项目至少保留一名有效项目管理员，无法直接移除或降级最后一名管理员。
              </p>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" onClick={() => setRoleGuideOpen(false)}>
              知道了
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 抽屉：成员生效权限详情 */}
      <Sheet
        open={Boolean(explainSubject)}
        onOpenChange={(open) => {
          if (!open) {
            setExplainSubject(null);
            setExplainResult(null);
            setExplainError(null);
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-full overflow-y-auto sm:max-w-md"
        >
          <SheetHeader className="border-b border-border">
            <SheetTitle>成员权限详情</SheetTitle>
            <SheetDescription>
              {explainSubject
                ? `${explainSubject.displayName} · ${explainSubject.scopeTitle}`
                : ""}
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-4 p-4">
            {explainBusy ? (
              <AsyncState
                state="loading"
                variant="compact"
                loadingLabel="正在核算生效权限…"
              />
            ) : explainError ? (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{explainError}</AlertDescription>
              </Alert>
            ) : explainResult ? (
              <>
                <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {explainResult.displayName}
                    </span>
                    <CopyableId
                      value={explainResult.userId}
                      label="成员 ID"
                      truncate={{ head: 8, tail: 4 }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                    <span>生效项目角色</span>
                    {explainResult.effectiveProjectRole ? (
                      <StatusBadge
                        tone={ROLE_TONE[explainResult.effectiveProjectRole]}
                      >
                        {roleLabel(explainResult.effectiveProjectRole)}
                      </StatusBadge>
                    ) : (
                      <span className="font-medium text-foreground">无</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                    <span>组织工作区角色</span>
                    <span className="text-foreground">
                      {orgRoleLabel(explainResult.organizationRole)}（仅准入）
                    </span>
                  </div>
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
                  <Alert variant="warning" role="status">
                    <ConsoleIcon name="shield" size={16} />
                    <AlertDescription>
                      该成员是当前项目最后一名有效管理员，系统不允许直接移除或降级。
                    </AlertDescription>
                  </Alert>
                )}

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-foreground">
                    权限来源明细
                  </h3>
                  <ul className="space-y-1.5">
                    {explainResult.sources.map((source, index) => (
                      <li
                        key={`${source.kind}-${source.scopeId}-${index}`}
                        className="rounded-lg border border-border bg-surface px-3 py-2 text-xs text-secondary-foreground"
                      >
                        {formatExplainSourceLabel(
                          source,
                          currentProject.name,
                          spaceNameById.get(source.scopeId),
                          docTitleById.get(source.scopeId),
                        )}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-3">
                  <h3 className="text-xs font-semibold text-foreground">
                    当前范围可执行操作
                  </h3>
                  {explainResult.effectiveActions.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      无任何可执行操作
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {ACTION_GROUPS.map((group) => {
                        const visibleActions = group.actions.filter((action) =>
                          explainResult.effectiveActions.includes(action),
                        );
                        if (visibleActions.length === 0) return null;
                        return (
                          <div key={group.title} className="space-y-1.5">
                            <p className="text-[11px] text-muted-foreground">
                              {group.title}
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {visibleActions.map((action) => (
                                <Badge
                                  key={action}
                                  variant="outline"
                                  className="px-2 py-0.5 text-[11px] font-normal"
                                >
                                  {actionLabel(action)}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {explainResult.directRole && (
                  <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                    当前范围存在直接授权（{roleLabel(explainResult.directRole)}
                    ）。移除该直接授权不会影响通过团队或其他层级继承而来的权限。
                  </p>
                )}
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </ListPage>
  );
};
