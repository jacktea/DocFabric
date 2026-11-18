import { Card, ConsoleIcon as Icon, Button, Label, Input } from "@docfabric/ui";
import {
  CopyableId,
  SettingsPage,
  StatusBadge,
  ConfirmAction,
  FormField,
} from "../patterns/index.ts";
import { FIXTURE_ORGS } from "../../fixtures/mockData.ts";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Project } from "../../types.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";

import type {
  CoreProject,
  CoreProjectVersion,
  ProjectAdminService,
} from "../../services/projectAdminService.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  isProjectSettingsDirty,
  projectSettingsDiff,
  projectSettingsForm,
  versionStatusLabel,
  type ProjectSettingsForm,
} from "../../services/projectAdminService.ts";

const LOCALES = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
];

interface ProjectSettingsViewProps {
  currentProject: Project;
  organizationName?: string;
  service?: ProjectAdminService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const ProjectSettingsView: React.FC<ProjectSettingsViewProps> = ({
  currentProject,
  organizationName,
  service,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      service ??
      (demoMode
        ? new FixtureProjectAdminService()
        : new HttpProjectAdminService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const [admin, setAdmin] = useState<ProjectAdminService>(baseService);
  useEffect(() => setAdmin(baseService), [baseService]);

  const [project, setProject] = useState<CoreProject | null>(null);
  const [projectEtag, setProjectEtag] = useState("");
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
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
  const [archiveOpen, setArchiveOpen] = useState(false);

  const isArchivedProject = project?.lifecycle === "archived";
  const isAdmin = project?.authorization.role === "administrator";
  const writable = isAdmin && !isArchivedProject;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const tagged = await admin.getProject(currentProject.id);
      const list = await admin.listVersions(currentProject.id);
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      setVersions(list.items);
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

  const handleCancel = () => {
    if (project) setForm(projectSettingsForm(project));
    if (!conflicted) setError(null);
    setSuccessMsg(null);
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
      setSuccessMsg("项目设置已保存；默认值的变更仅影响后续新建内容。");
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
      <div className="console-page console-management flex-1 overflow-y-auto">
        <div className="console-container">
          <AsyncState
            state="error"
            error={error}
            title="无法打开项目设置"
            secondaryAction={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
            primaryAction={{ label: "重试加载", onClick: () => void load() }}
          />
        </div>
      </div>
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

  const versionLabel = (id: string | null) => {
    if (!id) return "无默认版本";
    const v = versions.find((x) => x.versionId === id);
    return v ? `${v.key}（${versionStatusLabel(v.status)}）` : id;
  };

  return (
    <SettingsPage
      header={{
        title: "项目设置",
        description: `配置 ${project.name} 的基本资料、默认语言与默认产品版本。`,
        meta: <StatusBadge tone="neutral">{currentProject.code}</StatusBadge>,
        actions: (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {dirty && !isArchivedProject && (
              <span className="inline-flex items-center gap-1 text-[11px] text-warning-surface-foreground bg-warning-surface border border-warning-border rounded-md px-2.5 py-1">
                <span aria-hidden>●</span> 未保存的更改
              </span>
            )}
            {writable && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={!dirty || saving}
                  onClick={handleCancel}
                >
                  取消
                </Button>
                <Button
                  size="sm"
                  type="button"
                  disabled={!dirty || saving || conflicted}
                  onClick={() => void handleSave()}
                >
                  <Icon
                    name={saving ? "refresh" : "check"}
                    size={14}
                    className={saving ? "animate-spin" : ""}
                  />
                  {saving ? "保存中…" : "保存更改"}
                </Button>
              </>
            )}
          </div>
        ),
      }}
    >
      <div className="space-y-5">
        {isArchivedProject && (
          <Card className="gap-0 p-4 bg-secondary flex-row items-start gap-3 text-secondary-foreground">
            <Icon
              name="archive"
              size={20}
              className="text-muted-foreground shrink-0 mt-0.5"
            />
            <div className="text-xs">
              <span className="font-bold text-foreground">
                当前项目已归档（只读状态）
              </span>
              <p className="mt-0.5 leading-relaxed">
                项目设置已被冻结：新建、编辑与新发布构建全部拒绝。既有
                Revision、Publication
                与线上站点保留可读；站点停用是单独的显式操作。
              </p>
            </div>
          </Card>
        )}
        {!isAdmin && !isArchivedProject && (
          <Card className="gap-0 p-3 bg-[var(--console-canvas)] text-xs text-secondary-foreground flex-row items-start gap-2">
            <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
            <span>
              项目设置变更需要项目管理员权限；当前角色可查看设置但保存与归档不可用。
            </span>
          </Card>
        )}

        {error && (
          <div
            className="p-3 bg-destructive-surface border border-destructive-border rounded-xl text-xs text-destructive-surface-foreground flex items-start gap-2"
            role="alert"
            ref={saveError}
            tabIndex={-1}
          >
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-2">
              <p>
                {conflicted
                  ? "项目设置已被其他人修改。本地输入已保留。"
                  : error.message}
              </p>
              {conflicted && (
                <Button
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
        {successMsg && (
          <div
            className="p-3 bg-success-surface border border-success-border rounded-xl text-xs text-success-surface-foreground flex items-start gap-2"
            role="status"
          >
            <Icon name="check_circle" size={16} className="shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* 基本信息 */}
        <section className="console-panel p-6">
          <h2 className="console-section-title flex items-center gap-1.5 mb-4">
            <Icon name="badge" size={16} className="text-primary" />
            基本信息
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Label
                htmlFor="settings-project-name"
                className="block text-xs font-medium text-secondary-foreground mb-1"
              >
                项目名称 (Name){" "}
                <span className="text-destructive-surface-foreground">*</span>
              </Label>
              <Input
                id="settings-project-name"
                value={form.name}
                disabled={!writable}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                显示于项目导航与切换器；修改名称需项目管理员权限。
              </p>
            </div>
            <div>
              <Label className="block text-xs font-medium text-secondary-foreground mb-1">
                所属组织 (Organization)
              </Label>
              {(() => {
                const resolvedOrgName =
                  organizationName?.trim() ||
                  FIXTURE_ORGS.find((org) => org.id === project.organizationId)
                    ?.name ||
                  "";
                return (
                  <div className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground">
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
                );
              })()}
              <p className="text-[11px] text-muted-foreground mt-1">
                项目归属组织不可跨组织移动；组织级操作在 Project Hub 进行。
              </p>
            </div>
            <div>
              <Label className="block text-xs font-medium text-secondary-foreground mb-1">
                项目生命周期
              </Label>
              <div className="w-full min-h-9 px-3 py-2 bg-[var(--console-canvas)] border border-border rounded-lg text-xs text-muted-foreground flex items-center gap-1.5">
                <Icon name="lock" size={12} />
                {project.lifecycle === "archived"
                  ? "已归档（冻结）"
                  : "活跃 (active)"}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                生命周期仅经下方危险区的显式归档命令单向变更，无恢复。
              </p>
            </div>
          </div>
        </section>

        {/* 默认基线配置：双栏对齐铺满画布宽度 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
          {/* 语言与多语言 */}
          <section className="console-panel p-6 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <h2 className="console-section-title flex items-center gap-1.5">
                <Icon name="translate" size={16} className="text-primary" />
                语言与多语言支持
              </h2>
              <div>
                <Label
                  htmlFor="settings-default-locale"
                  className="block text-xs font-medium text-secondary-foreground mb-1"
                >
                  默认语言
                </Label>
                <SelectControl
                  id="settings-default-locale"
                  value={form.defaultLocale}
                  disabled={!writable}
                  onChange={(val) => setForm({ ...form, defaultLocale: val })}
                  className="w-full"
                  options={localeOptions}
                />
              </div>
            </div>
            <div className="p-3 bg-[var(--console-canvas)] border border-border rounded-lg text-[11px] text-muted-foreground leading-relaxed">
              更改默认语言仅作为<strong>后续新建文档</strong>
              的默认选项，绝不修改已有文档变体；已批准修订与历史 Publication
              保持不变。
            </div>
          </section>

          {/* 默认产品版本 */}
          <section className="console-panel p-6 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="console-section-title flex items-center gap-1.5">
                  <Icon
                    name="deployed_code"
                    size={16}
                    className="text-primary"
                  />
                  默认产品版本
                </h2>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className="text-primary hover:underline flex items-center gap-1"
                  onClick={() => {
                    window.location.hash = `/project/${currentProject.name.toLowerCase()}/versions`;
                  }}
                >
                  前往版本管理配置更多产品版本
                  <Icon name="arrow_forward" size={12} />
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label className="block text-xs font-medium text-secondary-foreground mb-1">
                    当前默认
                  </Label>
                  <div className="min-h-9 px-3 py-2 bg-[var(--console-canvas)] border border-border rounded-lg text-xs text-secondary-foreground flex items-center">
                    {versionLabel(project.defaultProductVersionId)}
                  </div>
                </div>
                <div>
                  <Label
                    htmlFor="settings-default-version"
                    className="block text-xs font-medium text-secondary-foreground mb-1"
                  >
                    切换默认产品版本
                  </Label>
                  <SelectControl
                    id="settings-default-version"

                    value={form.defaultProductVersionId ?? ""}
                    disabled={!writable}
                    onChange={(val) =>
                      setForm({
                        ...form,
                        defaultProductVersionId: val === "" ? null : val,
                      })
                    }
                    className="w-full"
                    options={[
                      {
                        value: "",
                        label: "无默认版本（新建内容不预填适用版本）",
                      },
                      ...versions
                        .filter((v) => v.status !== "archived")
                        .map((v) => ({
                          value: v.versionId,
                          label: `${v.key} · ${v.name}${
                            v.versionId === project.defaultProductVersionId
                              ? "（当前默认）"
                              : ""
                          }`,
                        })),
                    ]}
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                已归档版本不可成为默认（服务端 422
                拒绝）；归档当前默认版本前需先在此清除或切换默认。
              </p>
            </div>
            <div className="p-3 bg-[var(--console-canvas)] border border-border rounded-lg text-[11px] text-muted-foreground leading-relaxed">
              设为项目默认版本仅影响<strong>后续新建文档/FAQ/站点</strong>
              的初始适用范围，绝不改写已有历史内容的版本适用范围，也不轮换任何版本令牌。
            </div>
          </section>
        </div>

        {/* 危险区：项目归档 */}
        <section className="console-panel border-destructive-border p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-destructive-surface-foreground flex items-center gap-1.5">
                <Icon name="warning" size={16} />
                项目归档 (Danger Zone)
              </h2>
              <p className="text-xs text-secondary-foreground mt-1.5 leading-relaxed max-w-3xl">
                归档将单向冻结 {project.name}
                的一切新建、编辑与新发布构建；既有不可变 Revision、Publication
                与历史线上站点完整保留、继续可读，站点停用是单独的显式操作。归档不可恢复（restore
                不在产品范围内）。
              </p>
              <p className="text-[11px] text-muted-foreground mt-1">
                此操作不可撤销，执行前需要二次确认
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={!writable}
              onClick={() => setArchiveOpen(true)}
              className="shrink-0 bg-destructive-surface hover:bg-destructive-surface active:bg-destructive-surface text-destructive-surface-foreground"
            >
              <Icon name="archive" size={14} className="inline mr-1 -mt-0.5" />
              {isArchivedProject ? "该项目已处于归档状态" : "归档此项目..."}
            </Button>
          </div>
        </section>
      </div>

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
  const [archiveKey] = useState(() => crypto.randomUUID());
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
