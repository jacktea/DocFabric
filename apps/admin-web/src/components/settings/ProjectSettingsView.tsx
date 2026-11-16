import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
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
  service?: ProjectAdminService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const ProjectSettingsView: React.FC<ProjectSettingsViewProps> = ({
  currentProject,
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
    setError(null);
    setSuccessMsg(null);
  };

  const handleSave = async () => {
    if (!project || !form || !dirty) return;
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
      if (status === 412) await load();
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <ViewSkeleton label="正在加载项目设置" />;
  }

  if (error && !project) {
    return (
      <div className="console-page console-management flex-1 overflow-y-auto">
        <div className="console-container">
          <ViewErrorState
            error={error}
            title="无法打开项目设置"
            onRetry={() => void load()}
            secondary={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
          />
        </div>
      </div>
    );
  }

  if (!project || !form) return null;

  const versionLabel = (id: string | null) => {
    if (!id) return "无默认版本";
    const v = versions.find((x) => x.versionId === id);
    return v ? `${v.key}（${versionStatusLabel(v.status)}）` : id;
  };

  return (
    <div className="console-page console-management flex flex-1 h-full overflow-auto">
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="console-container">
          {/* 页头：脏状态与取消/保存（原型 8c2535dc 顶部右侧） */}
          <div className="console-management-header">
            <div>
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h1 className="console-page-title break-words">项目设置</h1>
                <span className="console-count">{currentProject.code}</span>
              </div>
              <p className="console-management-copy">
                配置 {project.name}
                项目的基本元数据、默认语言与默认产品版本基线。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {dirty && !isArchivedProject && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1">
                  <span aria-hidden>●</span> 未保存的更改
                </span>
              )}
              {!isArchivedProject && (
                <>
                  <button
                    type="button"
                    disabled={!dirty || saving}
                    onClick={handleCancel}
                    className="console-button"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!dirty || saving}
                    onClick={() => void handleSave()}
                    className="console-button console-button-primary"
                  >
                    <Icon
                      name={saving ? "refresh" : "check"}
                      size={14}
                      className={saving ? "animate-spin" : ""}
                    />
                    {saving ? "保存中…" : "保存更改"}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="space-y-5">
            {isArchivedProject && (
              <div className="console-panel p-4 bg-[var(--console-hover)] flex items-start gap-3 text-[var(--console-secondary)]">
                <Icon
                  name="archive"
                  size={20}
                  className="console-muted shrink-0 mt-0.5"
                />
                <div className="text-xs">
                  <span className="font-bold text-[var(--console-ink)]">
                    当前项目已归档（只读状态）
                  </span>
                  <p className="mt-0.5 leading-relaxed">
                    项目设置已被冻结：新建、编辑与新发布构建全部拒绝。既有
                    Revision、Publication
                    与线上站点保留可读；站点停用是单独的显式操作。
                  </p>
                </div>
              </div>
            )}
            {!isAdmin && !isArchivedProject && (
              <div className="console-panel p-3 bg-[var(--console-canvas)] text-xs text-[var(--console-secondary)] flex items-start gap-2">
                <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
                <span>
                  项目设置变更需要项目管理员权限；当前角色可查看设置但保存与归档不可用。
                </span>
              </div>
            )}

            {error && (
              <div
                className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-start gap-2"
                role="alert"
              >
                <Icon name="error" size={16} className="shrink-0 mt-0.5" />
                <span>{error.message}</span>
              </div>
            )}
            {successMsg && (
              <div
                className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-700 flex items-start gap-2"
                role="status"
              >
                <Icon
                  name="check_circle"
                  size={16}
                  className="shrink-0 mt-0.5"
                />
                <span>{successMsg}</span>
              </div>
            )}

            {/* 基本信息 */}
            <section className="console-panel p-6">
              <h2 className="console-section-title flex items-center gap-1.5 mb-4">
                <Icon
                  name="badge"
                  size={16}
                  className="text-[var(--console-accent)]"
                />
                基本信息
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label
                    htmlFor="settings-project-name"
                    className="block text-xs font-medium text-[var(--console-secondary)] mb-1"
                  >
                    项目名称 (Name) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="settings-project-name"
                    value={form.name}
                    disabled={!writable}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="console-input w-full text-xs focus:outline-none focus:border-[var(--console-accent)] focus:ring-1 focus:ring-[var(--console-accent)]"
                  />
                  <p className="text-[11px] text-[var(--console-muted)] mt-1">
                    显示于项目导航与切换器；修改名称需项目管理员权限。
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--console-secondary)] mb-1">
                    所属组织 (Organization)
                  </label>
                  <div className="w-full min-h-9 px-3 py-2 bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg text-xs font-mono text-[var(--console-muted)] flex items-center gap-1.5">
                    <Icon name="lock" size={12} />
                    <span className="truncate">{project.organizationId}</span>
                  </div>
                  <p className="text-[11px] text-[var(--console-muted)] mt-1">
                    项目归属组织不可跨组织移动；组织级操作在 Project Hub 进行。
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--console-secondary)] mb-1">
                    项目生命周期
                  </label>
                  <div className="w-full min-h-9 px-3 py-2 bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg text-xs text-[var(--console-muted)] flex items-center gap-1.5">
                    <Icon name="lock" size={12} />
                    {project.lifecycle === "archived"
                      ? "已归档（冻结）"
                      : "活跃 (active)"}
                  </div>
                  <p className="text-[11px] text-[var(--console-muted)] mt-1">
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
                    <Icon
                      name="translate"
                      size={16}
                      className="text-[var(--console-accent)]"
                    />
                    语言与多语言支持
                  </h2>
                  <div>
                    <label
                      htmlFor="settings-default-locale"
                      className="block text-xs font-medium text-[var(--console-secondary)] mb-1"
                    >
                      默认语言
                    </label>
                    <UiSelect
                      id="settings-default-locale"
                      sizeVariant="md"
                      value={form.defaultLocale}
                      disabled={!writable}
                      onChange={(val) =>
                        setForm({ ...form, defaultLocale: val })
                      }
                      className="w-full"
                      options={LOCALES}
                    />
                  </div>
                </div>
                <div className="p-3 bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg text-[11px] text-[var(--console-muted)] leading-relaxed">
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
                        className="text-[var(--console-accent)]"
                      />
                      默认产品版本
                    </h2>
                    <button
                      type="button"
                      className="text-xs text-[var(--console-accent)] hover:underline flex items-center gap-1"
                      onClick={() => {
                        window.location.hash = `/project/${currentProject.name.toLowerCase()}/versions`;
                      }}
                    >
                      前往版本管理配置更多产品版本
                      <Icon name="arrow_forward" size={12} />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[var(--console-secondary)] mb-1">
                        当前默认
                      </label>
                      <div className="min-h-9 px-3 py-2 bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg text-xs text-[var(--console-secondary)] flex items-center">
                        {versionLabel(project.defaultProductVersionId)}
                      </div>
                    </div>
                    <div>
                      <label
                        htmlFor="settings-default-version"
                        className="block text-xs font-medium text-[var(--console-secondary)] mb-1"
                      >
                        切换默认产品版本
                      </label>
                      <UiSelect
                        id="settings-default-version"
                        sizeVariant="md"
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
                  <p className="text-[11px] text-[var(--console-muted)]">
                    已归档版本不可成为默认（服务端 422
                    拒绝）；归档当前默认版本前需先在此清除或切换默认。
                  </p>
                </div>
                <div className="p-3 bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg text-[11px] text-[var(--console-muted)] leading-relaxed">
                  设为项目默认版本仅影响<strong>后续新建文档/FAQ/站点</strong>
                  的初始适用范围，绝不改写已有历史内容的版本适用范围，也不轮换任何版本令牌。
                </div>
              </section>
            </div>

            {/* 危险区：项目归档 */}
            <section className="console-panel border-rose-200 p-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-rose-700 flex items-center gap-1.5">
                    <Icon name="warning" size={16} />
                    项目归档 (Danger Zone)
                  </h2>
                  <p className="text-xs text-[var(--console-secondary)] mt-1.5 leading-relaxed max-w-3xl">
                    归档将单向冻结 {project.name}
                    的一切新建、编辑与新发布构建；既有不可变
                    Revision、Publication
                    与历史线上站点完整保留、继续可读，站点停用是单独的显式操作。归档不可恢复（restore
                    不在产品范围内）。
                  </p>
                  <p className="text-[11px] text-[var(--console-muted)] mt-1">
                    此操作不可撤销，执行前需要二次确认
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!writable}
                  onClick={() => setArchiveOpen(true)}
                  className="shrink-0 px-4 py-2 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 border border-rose-200 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
                >
                  <Icon
                    name="archive"
                    size={14}
                    className="inline mr-1 -mt-0.5"
                  />
                  {isArchivedProject ? "该项目已处于归档状态" : "归档此项目..."}
                </button>
              </div>
            </section>
          </div>
        </div>
      </main>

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
    </div>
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
  // 手写弹窗的键盘收敛：焦点移入/Tab 循环/Esc（提交中不关闭）/关闭后焦点恢复。
  const overlayRef = useDialogAccessibility({
    onClose: () => {
      if (!submitting) onClose();
    },
  });

  const armed = confirmText.trim() === project.name;

  const handleConfirm = async () => {
    if (!armed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(crypto.randomUUID());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`归档项目 ${project.name}`}
    >
      <div className="bg-white rounded-xl shadow-2xl border border-rose-100 w-full max-w-lg overflow-hidden flex flex-col">
        <div className="px-6 py-5 border-b border-rose-100/80 bg-rose-50/50 flex items-start gap-4">
          <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
            <Icon name="archive" size={22} />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-bold text-slate-900">
              归档项目“{project.name}”？
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              归档操作将冻结整个项目的写入与后续发布构建，且不可恢复。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1"
            aria-label="关闭对话框"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="p-6 space-y-4 text-xs text-slate-600 leading-relaxed">
          {error && (
            <div
              className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 flex items-start gap-2"
              role="alert"
            >
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          <div className="p-3.5 bg-slate-50 rounded-lg border border-slate-200 space-y-2">
            <p className="font-semibold text-slate-800">
              执行归档后的具体系统行为：
            </p>
            <ul className="list-disc list-inside space-y-1">
              <li>
                项目、空间、文档、复用内容与素材的一切新建/编辑写路径被拒绝；
              </li>
              <li>版本注册表与项目设置冻结为只读；</li>
              <li>后续站点发布构建不再解析该项目内容；</li>
              <li>
                既有不可变 Revision、Publication
                与历史线上站点完整保留并继续可读；
              </li>
              <li>停用既有线上站点是单独的显式操作，归档不自动执行；</li>
              <li>无恢复能力：解除归档不在产品范围内。</li>
            </ul>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              输入项目名称 <span className="font-mono">{project.name}</span>{" "}
              以确认
            </label>
            <input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
              placeholder={project.name}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              disabled={!armed || submitting}
              onClick={() => void handleConfirm()}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold disabled:opacity-40"
            >
              {submitting ? "归档中…" : "确认归档"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
