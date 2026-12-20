import { randomId } from "../../utils/randomId.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  ConsoleIcon as Icon,
  Button,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@docfabric/ui";
import {
  CopyableId,
  FormActions,
  Section,
  SettingsPage,
  StatusBadge,
  ConfirmAction,
  FormField,
} from "../patterns/index.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { useConsoleServices } from "../../services/consoleServices.ts";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Project } from "../../types.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ProjectAiSettingsSection } from "./ProjectAiSettingsSection.tsx";
import { ProjectEditorialSettingsSection } from "./ProjectEditorialSettingsSection.tsx";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  NAVIGATION_REQUEST_EVENT,
  normalizeHash,
  type NavigationRequestDetail,
} from "../../utils/navigationGuard.ts";
import type {
  CoreProject,
  ProjectAdminService,
} from "../../services/projectAdminService.ts";
import {
  isProjectSettingsDirty,
  projectSettingsDiff,
  projectSettingsForm,
  type ProjectSettingsForm,
} from "../../services/projectAdminService.ts";

const LOCALES = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
];

type ProjectSettingsTab = "basic" | "ai" | "editorial";

interface ProjectSettingsViewProps {
  currentProject: Project;
  organizationName?: string;
  service?: ProjectAdminService;
  registerLeave?: (check: (() => boolean) | null) => void;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const ProjectSettingsView: React.FC<ProjectSettingsViewProps> = ({
  currentProject,
  organizationName,
  service,
  registerLeave,
  demo = false,
}) => {
  const demoMode = demo;
  const { organizationModels } = useAuth();
  const consoleServices = useConsoleServices(demoMode);
  const baseService = useMemo(
    () => service ?? consoleServices.projectAdmin,
    [service, consoleServices],
  );
  const [admin, setAdmin] = useState<ProjectAdminService>(baseService);
  useEffect(() => setAdmin(baseService), [baseService]);

  const [project, setProject] = useState<CoreProject | null>(null);
  const [projectEtag, setProjectEtag] = useState("");
  const [form, setForm] = useState<ProjectSettingsForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const reloadFocus = useDialogFocus();
  const saveError = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);
  const approvedLeaveHashRef = useRef<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ProjectSettingsTab>("basic");
  const [aiDirty, setAiDirty] = useState(false);
  const [editorialDirty, setEditorialDirty] = useState(false);
  const [editorialResetSignal, setEditorialResetSignal] = useState(0);
  const [pendingTab, setPendingTab] = useState<ProjectSettingsTab | null>(null);

  const isArchivedProject = project?.lifecycle === "archived";
  const isAdmin = project?.authorization.role === "administrator";
  const writable = isAdmin && !isArchivedProject;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const tagged = await admin.getProject(currentProject.id);
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      setForm(projectSettingsForm(tagged.value));
      setSuccessMsg(null);
      setConflicted(false);
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      setLoading(false);
    }
  }, [admin, currentProject.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = project && form ? isProjectSettingsDirty(project, form) : false;
  const anyDirty = dirty || aiDirty || editorialDirty;

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    if (anyDirty) {
      window.addEventListener("beforeunload", beforeUnload);
    }
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [anyDirty]);

  useEffect(() => {
    const requestNavigation = (event: Event) => {
      const detail = (event as CustomEvent<NavigationRequestDetail>).detail;
      if (savingRef.current) {
        event.preventDefault();
        return;
      }
      if (
        anyDirty &&
        !window.confirm("离开会丢弃未保存的项目设置。确认离开？")
      ) {
        event.preventDefault();
        return;
      }
      const nextHash = normalizeHash(detail?.hash ?? "");
      approvedLeaveHashRef.current = nextHash || null;
    };
    window.addEventListener(NAVIGATION_REQUEST_EVENT, requestNavigation);
    return () =>
      window.removeEventListener(NAVIGATION_REQUEST_EVENT, requestNavigation);
  }, [anyDirty]);

  useEffect(() => {
    if (!registerLeave) return;
    registerLeave(() => {
      if (
        approvedLeaveHashRef.current &&
        approvedLeaveHashRef.current === window.location.hash
      ) {
        approvedLeaveHashRef.current = null;
        return true;
      }
      return (
        !savingRef.current &&
        (!anyDirty || window.confirm("离开会丢弃未保存的项目设置。确认离开？"))
      );
    });
    return () => registerLeave(null);
  }, [anyDirty, registerLeave]);

  const handleCancel = () => {
    if (project) setForm(projectSettingsForm(project));
    if (!conflicted) setError(null);
    setSuccessMsg(null);
  };

  const handleTabChange = (nextTab: string) => {
    const target = nextTab as ProjectSettingsTab;
    if (target === activeTab) return;
    const activeTabDirty =
      (activeTab === "basic" && dirty) ||
      (activeTab === "ai" && aiDirty) ||
      (activeTab === "editorial" && editorialDirty);
    if (activeTabDirty) {
      setPendingTab(target);
      return;
    }
    setActiveTab(target);
  };

  const handleSave = async () => {
    if (
      !project ||
      !form ||
      !dirty ||
      !writable ||
      conflicted ||
      savingRef.current
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const tagged = await admin.updateProject(
        project.projectId,
        projectSettingsDiff(project, form),
        projectEtag,
      );
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      setForm(projectSettingsForm(tagged.value));
      setSuccessMsg("项目设置已保存。");
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(viewErrorFrom(err));
      if (status === 412) setConflicted(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    if (error && !loading) saveError.current?.focus();
  }, [error, loading]);

  if (loading) {
    return (
      <AsyncState
        state="loading"
        loadingLabel="正在加载项目设置"
        variant="page"
      />
    );
  }

  if (error && !project) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开项目设置"
        secondaryAction={{
          label: "重新登录",
          onClick: () => (window.location.hash = "#/login"),
        }}
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  }

  if (!project || !form) return null;

  const localeOptions = LOCALES.some(
    (option) => option.value === project.defaultLocale,
  )
    ? LOCALES
    : [
        { value: project.defaultLocale, label: project.defaultLocale },
        ...LOCALES,
      ];

  const resolvedOrgName =
    organizationName?.trim() ||
    organizationModels.find((org) => org.id === project.organizationId)?.name ||
    "";

  return (
    <SettingsPage
      data-testid="project-settings-view"
      header={{
        title: "项目设置",
        description: `配置 ${project.name} 的基本资料、默认语言、AI 能力与编校审阅策略。`,
        meta: (
          <StatusBadge tone={isAdmin ? "accent" : "neutral"}>
            {isAdmin ? "项目管理员" : "只读查看"}
          </StatusBadge>
        ),
      }}
      banners={
        <>
          {isArchivedProject && (
            <Alert role="status">
              <Icon name="archive" size={16} />
              <AlertTitle>当前项目已归档（只读状态）</AlertTitle>
              <AlertDescription>
                项目设置已被冻结：新建、编辑与新发布构建全部拒绝。既有
                Revision、Publication
                与线上站点保留可读；站点停用是单独的显式操作。
              </AlertDescription>
            </Alert>
          )}
          {!isAdmin && !isArchivedProject && (
            <Alert variant="info" role="status">
              <Icon name="lock" size={16} />
              <AlertDescription>
                项目设置变更需要项目管理员权限；当前角色可查看设置但保存与归档不可用。
              </AlertDescription>
            </Alert>
          )}
        </>
      }
    >
      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="space-y-3"
      >
        <TabsList aria-label="项目设置分类">
          <TabsTrigger value="basic" data-testid="project-settings-tab-basic">
            基本设置
          </TabsTrigger>
          <TabsTrigger value="ai" data-testid="project-settings-tab-ai">
            AI 能力
          </TabsTrigger>
          <TabsTrigger
            value="editorial"
            data-testid="project-settings-tab-editorial"
          >
            编校与审阅
          </TabsTrigger>
        </TabsList>

        <TabsContent value="basic" className="space-y-3.5">
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
            className="space-y-3.5"
          >
            {error && (
              <div
                className="flex items-start gap-2 rounded-xl border border-destructive-border bg-destructive-surface p-3 text-xs text-destructive-surface-foreground"
                role="alert"
                ref={saveError}
                tabIndex={-1}
              >
                <Icon name="error" size={16} className="mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-2">
                  <p>
                    {conflicted
                      ? "项目设置已被其他人修改。本地输入已保留。"
                      : error.message}
                  </p>
                  {conflicted && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setReloadOpen(true)}
                    >
                      重新载入最新设置
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* 基本信息 */}
            <Section
              id="project-basic-settings-heading"
              title={
                <span className="flex items-center gap-1.5">
                  <Icon name="badge" size={16} className="text-primary" />
                  基本信息
                </span>
              }
            >
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <FormField
                  id="settings-project-name"
                  label="项目名称"
                  required
                  description="显示于项目导航与切换器；修改名称需项目管理员权限。"
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={form.name}
                      disabled={!writable}
                      onChange={(e) => {
                        setForm({ ...form, name: e.target.value });
                        setSuccessMsg(null);
                      }}
                      className="w-full"
                    />
                  )}
                </FormField>

                <FormField
                  id="settings-project-org"
                  label="所属组织"
                  description="项目归属组织不可跨组织移动；组织级操作在 Project Hub 进行。"
                >
                  {(controlProps) => (
                    <div
                      id={controlProps.id}
                      aria-describedby={controlProps["aria-describedby"]}
                      className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Icon
                          name="lock"
                          size={12}
                          className="shrink-0 text-muted-foreground"
                        />
                        <span className="truncate font-medium">
                          {resolvedOrgName || project.organizationId}
                        </span>
                      </span>
                      <CopyableId
                        value={project.organizationId}
                        label="组织 ID"
                        className="shrink-0"
                      />
                    </div>
                  )}
                </FormField>

                <FormField
                  id="settings-project-lifecycle"
                  label="项目生命周期"
                  description="生命周期仅经下方危险区的显式归档命令单向变更，无恢复。"
                >
                  {(controlProps) => (
                    <div
                      id={controlProps.id}
                      aria-describedby={controlProps["aria-describedby"]}
                      className="flex min-h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                    >
                      <Icon name="lock" size={12} />
                      {project.lifecycle === "archived"
                        ? "已归档（冻结）"
                        : "正常启用"}
                    </div>
                  )}
                </FormField>
              </div>
            </Section>

            {/* 默认基线配置 */}
            <Section
              id="project-locale-settings-heading"
              title={
                <span className="flex items-center gap-1.5">
                  <Icon name="translate" size={16} className="text-primary" />
                  语言与多语言支持
                </span>
              }
            >
              <div className="space-y-4">
                <FormField id="settings-default-locale" label="默认语言">
                  {(controlProps) => (
                    <SelectControl
                      id={controlProps.id}
                      value={form.defaultLocale}
                      disabled={!writable}
                      onChange={(val) => {
                        setForm({ ...form, defaultLocale: val });
                        setSuccessMsg(null);
                      }}
                      className="w-full max-w-md"
                      options={localeOptions}
                    />
                  )}
                </FormField>
                <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
                  更改默认语言仅作为<strong>后续新建文档</strong>
                  的默认选项，绝不修改已有文档变体；已批准修订与历史发布版本
                  保持不变。
                </div>
              </div>
            </Section>

            <FormActions
              dirty={dirty}
              dirtyHint="有未保存的更改"
              saving={saving}
              hideActions={!writable}
              cancelLabel="取消"
              submitLabel="保存更改"
              submitType="submit"
              cancelDisabled={!dirty || saving}
              submitDisabled={!dirty || saving || conflicted}
              onCancel={handleCancel}
              status={
                saving
                  ? "正在保存项目设置…"
                  : successMsg
                    ? successMsg
                    : undefined
              }
            />
          </form>

          {/* 危险区：项目归档 */}
          <Section
            id="project-danger-zone-heading"
            className="border-destructive-border"
          >
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
              <div className="min-w-0">
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-destructive-surface-foreground">
                  <Icon name="warning" size={16} />
                  项目归档 (Danger Zone)
                </h2>
                <p className="mt-1.5 max-w-3xl text-xs leading-relaxed text-secondary-foreground">
                  归档将单向冻结 {project.name}
                  的一切新建、编辑与新发布构建；既有不可变 Revision、发布版本
                  与历史线上站点完整保留、继续可读，站点停用是单独的显式操作。归档不可恢复（restore
                  不在产品范围内）。
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  此操作不可撤销，执行前需要二次确认
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={!writable}
                onClick={() => setArchiveOpen(true)}
                className="shrink-0 bg-destructive-surface text-destructive-surface-foreground hover:bg-destructive-surface active:bg-destructive-surface"
              >
                <Icon
                  name="archive"
                  size={14}
                  className="mr-1 -mt-0.5 inline"
                />
                {isArchivedProject ? "该项目已处于归档状态" : "归档此项目..."}
              </Button>
            </div>
          </Section>
        </TabsContent>

        <TabsContent value="ai" className="space-y-3.5">
          {/* AI 能力开关与用量统计 */}
          <ProjectAiSettingsSection
            projectId={project.projectId}
            isAdmin={isAdmin}
            isArchived={isArchivedProject}
            demo={demoMode}
            onDirtyChange={setAiDirty}
          />
        </TabsContent>

        <TabsContent value="editorial" className="space-y-3.5">
          <ProjectEditorialSettingsSection
            projectId={project.projectId}
            isAdmin={isAdmin}
            isArchived={isArchivedProject}
            service={admin}
            demo={demoMode}
            resetSignal={editorialResetSignal}
            onDirtyChange={setEditorialDirty}
          />
        </TabsContent>
      </Tabs>

      <ConfirmAction
        open={pendingTab !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTab(null);
        }}
        ariaLabel="切换设置标签页"
        title="放弃当前标签页的未保存更改？"
        description="当前标签页存在未保存的修改，切换后未保存内容将丢失。"
        cancelLabel="继续编辑"
        confirmLabel="放弃并切换"
        confirmVariant="destructive"
        onConfirm={() => {
          const next = pendingTab;
          setPendingTab(null);
          if (activeTab === "basic") handleCancel();
          if (activeTab === "editorial") {
            setEditorialResetSignal((value) => value + 1);
          }
          setAiDirty(false);
          setEditorialDirty(false);
          if (next) setActiveTab(next);
        }}
      />

      <ConfirmAction
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        {...reloadFocus}
        title="重新载入项目设置？"
        description="载入最新设置会丢弃当前未保存的输入。"
        confirmLabel="载入并丢弃输入"
        onConfirm={async () => {
          setReloadOpen(false);
          await load();
        }}
      />
      {archiveOpen && (
        <ArchiveProjectModal
          project={project}
          onClose={() => setArchiveOpen(false)}
          onConfirm={async (idempotencyKey) => {
            await admin.archiveProject(project.projectId, idempotencyKey);
            setArchiveOpen(false);
            await load();
          }}
        />
      )}
    </SettingsPage>
  );
};

/** 项目归档二次确认（显式 Idempotency-Key 命令；归档已归档项目为授权 no-op）。 */
function ArchiveProjectModal({
  project,
  onClose,
  onConfirm,
}: {
  project: CoreProject;
  onClose: () => void;
  onConfirm: (idempotencyKey: string) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [archiveKey] = useState(() => randomId());
  const dialogFocus = useDialogFocus();

  const armed = confirmText.trim() === project.name;

  const handleConfirm = async () => {
    if (!armed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(archiveKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ConfirmAction
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      {...dialogFocus}
      ariaLabel={`归档项目 ${project.name}`}
      title={`归档项目“${project.name}”？`}
      description="归档后，项目及其内容只读，新发布构建将被拒绝。历史修订、发布制品与既有线上站点保留。停用线上站点须单独操作。"
      details={
        <div className="space-y-3">
          <FormField
            id="archive-project-name"
            label={`输入项目名称 ${project.name} 以确认`}
          >
            {(control) => (
              <Input
                {...control}
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                disabled={submitting}
              />
            )}
          </FormField>
          {error && (
            <p role="alert" className="text-destructive-surface-foreground">
              {error}
            </p>
          )}
        </div>
      }
      confirmLabel="确认归档"
      confirming={submitting}
      confirmDisabled={!armed}
      onConfirm={handleConfirm}
    />
  );
}
