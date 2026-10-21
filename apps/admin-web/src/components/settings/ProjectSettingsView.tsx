import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { EditorDialog } from "../editor/EditorDialog.tsx";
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
  const baseService = useMemo(
    () =>
      service ??
      (demo ? new FixtureProjectAdminService() : new HttpProjectAdminService()),
    [service, demo],
  );
  const [admin, setAdmin] = useState<ProjectAdminService>(baseService);
  useEffect(() => setAdmin(baseService), [baseService]);

  const [project, setProject] = useState<CoreProject | null>(null);
  const [projectEtag, setProjectEtag] = useState("");
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
  const [form, setForm] = useState<ProjectSettingsForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);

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
      setError(err instanceof Error ? err.message : String(err));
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
      setError(err instanceof Error ? err.message : String(err));
      if (status === 412) await load();
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div
        className="flex-1 p-8 bg-slate-50/50"
        role="status"
        aria-label="正在加载项目设置"
      >
        <div className="animate-pulse space-y-4 max-w-4xl">
          <div className="h-8 w-64 bg-slate-200 rounded" />
          <div className="h-4 w-96 bg-slate-100 rounded" />
          <div className="h-64 bg-slate-100 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error && !project) {
    return (
      <div className="flex-1 p-8 bg-slate-50/50" role="alert">
        <h1 className="text-lg font-semibold text-slate-800">
          无法打开项目设置
        </h1>
        <p className="text-sm text-slate-500 mt-1">{error}</p>
        <div className="flex gap-2 mt-4">
          <button
            className="px-3 py-2 bg-brand-600 text-white rounded-lg text-xs font-medium"
            onClick={() => void load()}
          >
            重试加载
          </button>
          <button
            className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
            onClick={() => setConnectOpen(true)}
          >
            连接 Core API
          </button>
        </div>
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={(baseUrl, token) => {
              setAdmin(
                new HttpProjectAdminService(baseUrl, () => ({
                  Authorization: `Bearer ${token}`,
                })),
              );
              setConnectOpen(false);
            }}
          />
        )}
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
    <div className="flex flex-1 h-full overflow-auto bg-slate-50 text-slate-800">
      <main className="flex-1 min-w-0 px-8 py-6 max-w-4xl">
        {/* 页头：脏状态与取消/保存（原型 8c2535dc 顶部右侧） */}
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                项目设置
              </h1>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-slate-100 text-slate-600 border border-slate-200">
                {currentProject.code}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              配置 {project.name}
              项目的基本元数据、默认语言与默认产品版本基线。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {dirty && !isArchivedProject && (
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                <span aria-hidden>●</span> 未保存的更改
              </span>
            )}
            {!isArchivedProject && (
              <>
                <button
                  type="button"
                  disabled={!dirty || saving}
                  onClick={handleCancel}
                  className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!dirty || saving}
                  onClick={() => void handleSave()}
                  className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold shadow-sm disabled:opacity-40 flex items-center gap-1.5"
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

        {isArchivedProject && (
          <div className="mb-4 p-4 bg-slate-100 border border-slate-300 rounded-xl flex items-start gap-3 text-slate-700">
            <Icon
              name="archive"
              size={20}
              className="text-slate-500 shrink-0 mt-0.5"
            />
            <div className="text-xs">
              <span className="font-bold text-slate-800">
                当前项目已归档（只读状态）
              </span>
              <p className="mt-0.5 text-slate-600 leading-relaxed">
                项目设置已被冻结：新建、编辑与新发布构建全部拒绝。既有
                Revision、Publication
                与线上站点保留可读；站点停用是单独的显式操作。
              </p>
            </div>
          </div>
        )}
        {!isAdmin && !isArchivedProject && (
          <div className="mb-4 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 flex items-start gap-2">
            <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
            <span>
              项目设置变更需要项目管理员权限；当前角色可查看设置但保存与归档不可用。
            </span>
          </div>
        )}

        {error && (
          <div
            className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
            role="alert"
          >
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {successMsg && (
          <div
            className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-700 flex items-start gap-2"
            role="status"
          >
            <Icon name="check_circle" size={16} className="shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* 基本信息 */}
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 mb-5">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5 mb-4">
            <Icon name="badge" size={16} className="text-brand-600" />
            基本信息
          </h2>
          <div className="space-y-4">
            <div>
              <label
                htmlFor="settings-project-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                项目名称 (Name) <span className="text-rose-500">*</span>
              </label>
              <input
                id="settings-project-name"
                value={form.name}
                disabled={!writable}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  所属组织 (Organization)
                </label>
                <div className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-500 flex items-center gap-1.5">
                  <Icon name="lock" size={12} />
                  {project.organizationId}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  项目归属组织不可跨组织移动；组织级操作在 Project Hub 进行。
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  项目生命周期
                </label>
                <div className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500 flex items-center gap-1.5">
                  <Icon name="lock" size={12} />
                  {project.lifecycle === "archived"
                    ? "已归档（冻结）"
                    : "活跃 (active)"}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  生命周期仅经下方危险区的显式归档命令单向变更，无恢复。
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 语言与多语言 */}
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 mb-5">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5 mb-4">
            <Icon name="translate" size={16} className="text-brand-600" />
            语言与多语言支持
          </h2>
          <div className="space-y-3">
            <div className="md:w-1/2">
              <label
                htmlFor="settings-default-locale"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                默认语言
              </label>
              <select
                id="settings-default-locale"
                value={form.defaultLocale}
                disabled={!writable}
                onChange={(e) =>
                  setForm({ ...form, defaultLocale: e.target.value })
                }
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              >
                {LOCALES.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200/60 rounded-lg text-[11px] text-slate-500 leading-relaxed">
              更改默认语言仅作为<strong>后续新建文档</strong>
              的默认选项，绝不修改已有文档变体；已批准修订与历史 Publication
              保持不变。
            </div>
          </div>
        </section>

        {/* 默认产品版本 */}
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 mb-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
              <Icon name="deployed_code" size={16} className="text-brand-600" />
              默认产品版本
            </h2>
            <button
              type="button"
              className="text-xs text-brand-700 hover:underline flex items-center gap-1"
              onClick={() => {
                window.location.hash = `/project/${currentProject.name.toLowerCase()}/versions`;
              }}
            >
              前往版本管理配置更多产品版本
              <Icon name="arrow_forward" size={12} />
            </button>
          </div>
          <div className="md:w-1/2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              当前默认
            </label>
            <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 mb-2">
              {versionLabel(project.defaultProductVersionId)}
            </div>
            <label
              htmlFor="settings-default-version"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              切换默认产品版本
            </label>
            <select
              id="settings-default-version"
              value={form.defaultProductVersionId ?? ""}
              disabled={!writable}
              onChange={(e) =>
                setForm({
                  ...form,
                  defaultProductVersionId:
                    e.target.value === "" ? null : e.target.value,
                })
              }
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
            >
              <option value="">无默认版本（新建内容不预填适用版本）</option>
              {versions
                .filter((v) => v.status !== "archived")
                .map((v) => (
                  <option key={v.versionId} value={v.versionId}>
                    {v.key} · {v.name}
                    {v.versionId === project.defaultProductVersionId
                      ? "（当前默认）"
                      : ""}
                  </option>
                ))}
            </select>
            <p className="text-[11px] text-slate-400 mt-1">
              已归档版本不可成为默认（服务端 422
              拒绝）；归档当前默认版本前需先在此清除或切换默认。
            </p>
            <div className="p-3 bg-slate-50 border border-slate-200/60 rounded-lg text-[11px] text-slate-500 leading-relaxed mt-2">
              设为项目默认版本仅影响<strong>后续新建文档/FAQ/站点</strong>
              的初始适用范围，绝不改写已有历史内容的版本适用范围，也不轮换任何版本令牌。
            </div>
          </div>
        </section>

        {/* 危险区：项目归档 */}
        <section className="bg-white rounded-xl border border-rose-200 shadow-sm p-6">
          <h2 className="text-sm font-bold text-rose-700 flex items-center gap-1.5">
            <Icon name="warning" size={16} />
            项目归档 (Danger Zone)
          </h2>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            归档将单向冻结 {project.name}
            的一切新建、编辑与新发布构建；既有不可变 Revision、Publication
            与历史线上站点完整保留、继续可读，站点停用是单独的显式操作。归档不可恢复（restore
            不在产品范围内）。
          </p>
          <div className="pt-4 flex items-center justify-between">
            <span className="text-[11px] text-slate-400">
              此操作不可撤销，执行前需要二次确认
            </span>
            <button
              type="button"
              disabled={!writable}
              onClick={() => setArchiveOpen(true)}
              className="px-4 py-2 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 border border-rose-200 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
            >
              <Icon name="archive" size={14} className="inline mr-1 -mt-0.5" />
              {isArchivedProject ? "该项目已处于归档状态" : "归档此项目..."}
            </button>
          </div>
        </section>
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

      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(baseUrl, token) => {
            setAdmin(
              new HttpProjectAdminService(baseUrl, () => ({
                Authorization: `Bearer ${token}`,
              })),
            );
            setConnectOpen(false);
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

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

function CoreConnectDialog({
  onClose,
  onConnect,
}: {
  onClose: () => void;
  onConnect: (baseUrl: string, token: string) => void;
}) {
  return (
    <EditorDialog title="连接 Core API" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          onConnect(String(f.get("base")), String(f.get("token")));
        }}
      >
        <p className="text-sm text-slate-500">
          凭证仅用于当前页面内存。项目设置与版本注册表按当前项目上下文加载。
        </p>
        <label className="block">
          API 地址
          <input
            autoFocus
            required
            name="base"
            defaultValue="/api/v1"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <label className="block">
          Bearer 凭证
          <input
            required
            name="token"
            type="password"
            autoComplete="off"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <button className="px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold w-full">
          连接并加载
        </button>
      </form>
    </EditorDialog>
  );
}
