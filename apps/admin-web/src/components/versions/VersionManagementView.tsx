import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { EditorDialog } from "../editor/EditorDialog.tsx";
import type {
  CoreProject,
  CoreProjectVersion,
  ProjectAdminService,
  VersionStatus,
} from "../../services/projectAdminService.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  nextVersionStatuses,
  VERSION_KEY_PATTERN,
  versionStatusLabel,
} from "../../services/projectAdminService.ts";

const STATUS_CHIP: Record<VersionStatus, string> = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  maintenance: "bg-amber-50 text-amber-700 border-amber-200",
  archived: "bg-slate-100 text-slate-600 border-slate-200",
};

interface VersionManagementViewProps {
  currentProject: Project;
  service?: ProjectAdminService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const VersionManagementView: React.FC<VersionManagementViewProps> = ({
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TaggedVersion | null>(null);
  const [detailTarget, setDetailTarget] = useState<CoreProjectVersion | null>(
    null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const isArchivedProject = project?.lifecycle === "archived";
  const isAdmin = project?.authorization.role === "administrator";
  const writable = isAdmin && !isArchivedProject;
  const defaultId = project?.defaultProductVersionId ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const tagged = await admin.getProject(currentProject.id);
      const list = await admin.listVersions(currentProject.id);
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      setVersions(list.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [admin, currentProject.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const flashFeedback = (message: string) => {
    setFeedback(message);
    window.setTimeout(
      () => setFeedback((cur) => (cur === message ? null : cur)),
      5000,
    );
  };

  /** 打开编辑前取当前版本表示：元数据 ETag 随每次成功写轮换。 */
  const openEditor = async (version: CoreProjectVersion) => {
    setError(null);
    try {
      const tagged = await admin.getVersion(version.versionId);
      setEditTarget({ version: tagged.value, etag: tagged.etag });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const setDefault = async (version: CoreProjectVersion) => {
    if (!project) return;
    setRowBusy(version.versionId);
    setError(null);
    try {
      const tagged = await admin.updateProject(
        project.projectId,
        { defaultProductVersionId: version.versionId },
        projectEtag,
      );
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      flashFeedback(
        `默认产品版本已切换为 ${version.key}；仅影响后续新建文档/FAQ/站点的初始值，既有内容适用范围与来源规则不变。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if ((err as { status?: number }).status === 412) await load();
    } finally {
      setRowBusy(null);
    }
  };

  const governanceNote = isArchivedProject
    ? "项目已归档：版本注册表保持只读，新建/改名/状态推进/设为默认全部冻结。"
    : !isAdmin
      ? "版本治理（创建/改名/状态推进/设为默认）需要项目管理员权限；当前角色可查看完整注册表。"
      : null;

  if (loading) {
    return (
      <div
        className="flex-1 p-8 bg-slate-50/50"
        role="status"
        aria-label="正在加载版本注册表"
      >
        <div className="animate-pulse space-y-4 max-w-5xl">
          <div className="h-8 w-64 bg-slate-200 rounded" />
          <div className="h-4 w-96 bg-slate-100 rounded" />
          <div className="h-40 bg-slate-100 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error && !project) {
    return (
      <div className="flex-1 p-8 bg-slate-50/50" role="alert">
        <h1 className="text-lg font-semibold text-slate-800">
          无法打开版本管理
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

  return (
    <div className="flex flex-1 h-full overflow-hidden bg-slate-50 text-slate-800">
      <main className="flex-1 flex flex-col overflow-auto min-w-0 px-8 py-6">
        {/* 页头 */}
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                产品版本管理
              </h1>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-brand-50 text-brand-700 border border-brand-200">
                独立分类维度
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-3xl leading-relaxed">
              管理 {currentProject.name}
              项目支持的产品版本元数据。产品版本仅作为内容适用性分类维度，独立于定义修订
              (Revision) 与发布快照 (Publication)。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!admin.demo && (
              <button
                className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
                onClick={() => setConnectOpen(true)}
              >
                连接 Core API
              </button>
            )}
            <button
              type="button"
              disabled={!writable}
              title={writable ? undefined : (governanceNote ?? undefined)}
              onClick={() => setCreateOpen(true)}
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Icon name="add" size={14} />
              新建产品版本
            </button>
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
                版本注册表与项目设置已被冻结：新建、编辑、状态推进与新发布构建全部拒绝。既有
                Revision、Publication 与线上站点保留可读。
              </p>
            </div>
          </div>
        )}
        {!isArchivedProject && governanceNote && (
          <div className="mb-4 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 flex items-start gap-2">
            <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
            <span>{governanceNote}</span>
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
        {feedback && (
          <div
            className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-700 flex items-start gap-2"
            role="status"
          >
            <Icon name="check_circle" size={16} className="shrink-0 mt-0.5" />
            <span>{feedback}</span>
          </div>
        )}

        {/* 版本列表 */}
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <header className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-slate-800 shrink-0">
              产品版本列表（共 {versions.length} 个版本）
            </h2>
            <span className="text-[11px] text-slate-400 text-right">
              引用概况按需在文档/FAQ/站点消费模块解析；注册表不提供计数
            </span>
          </header>
          {versions.length === 0 ? (
            <div className="p-10 text-center" role="status">
              <p className="text-sm text-slate-500">尚无产品版本</p>
              <p className="text-xs text-slate-400 mt-1">
                新建第一个版本后，新建文档/FAQ 即可选择适用范围
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-100 bg-slate-50/60">
                    <th className="px-5 py-2.5 font-medium">版本标识</th>
                    <th className="px-4 py-2.5 font-medium">显示名称</th>
                    <th className="px-4 py-2.5 font-medium">适用状态</th>
                    <th className="px-4 py-2.5 font-medium">默认版本</th>
                    <th className="px-4 py-2.5 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((version) => {
                    const isDefault = version.versionId === defaultId;
                    const frozen = version.status === "archived";
                    return (
                      <tr
                        key={version.versionId}
                        className="border-b border-slate-50 last:border-0"
                      >
                        <td className="px-5 py-3">
                          <span className="font-mono font-semibold text-slate-800">
                            {version.key}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {version.name}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 rounded font-medium border px-2 py-0.5 ${STATUS_CHIP[version.status]}`}
                          >
                            {version.status !== "archived" && (
                              <span aria-hidden>●</span>
                            )}
                            {versionStatusLabel(version.status)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {isDefault ? (
                            <span className="inline-flex items-center gap-1 rounded bg-brand-50 text-brand-700 border border-brand-200 px-2 py-0.5 font-medium">
                              ★ 是
                            </span>
                          ) : (
                            <span className="text-slate-400">否</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {frozen ? (
                            <>
                              <button
                                type="button"
                                className="text-brand-700 hover:underline"
                                onClick={() => setDetailTarget(version)}
                              >
                                查看详情
                              </button>
                              {isDefault && (
                                <span className="ml-2 text-[10px] text-slate-400">
                                  默认指针残留（先切换默认）
                                </span>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={!writable}
                                className="text-brand-700 hover:underline disabled:opacity-40 disabled:no-underline"
                                onClick={() => void openEditor(version)}
                              >
                                编辑
                              </button>
                              <span className="mx-2 text-slate-200">|</span>
                              {isDefault ? (
                                <span className="text-slate-400">已默认</span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={
                                    !writable || rowBusy === version.versionId
                                  }
                                  className="text-brand-700 hover:underline disabled:opacity-40 disabled:no-underline"
                                  onClick={() => void setDefault(version)}
                                >
                                  {rowBusy === version.versionId
                                    ? "切换中…"
                                    : "设为默认"}
                                </button>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 架构与语义约定（冻结规则） */}
        <section className="mt-5 p-4 bg-white rounded-xl border border-slate-200 text-xs text-slate-600 leading-relaxed">
          <h3 className="text-sm font-bold text-brand-700 flex items-center gap-1.5 mb-2">
            <Icon name="architecture" size={16} />
            架构与语义约定
          </h3>
          <ol className="list-decimal list-inside space-y-1">
            <li>
              <strong>默认版本仅影响未来</strong>
              ：新建文档与 FAQ
              的初始默认适用值。绝不级联篡改已有历史内容的版本适用范围。
            </li>
            <li>
              <strong>产品版本为元数据标签</strong>
              ：属于元数据分类，绝非 Git 分支或继承模型，无版本继承或合并机制。
            </li>
            <li>
              <strong>站点发布按需过滤</strong>
              ：站点发布 (Publication) 按需过滤勾选对应的产品版本，互不冲突。
            </li>
          </ol>
        </section>
      </main>

      {createOpen && (
        <CreateVersionDrawer
          onClose={() => setCreateOpen(false)}
          onCreate={async (input, idempotencyKey) => {
            const created = await admin.createVersion(
              currentProject.id,
              input,
              idempotencyKey,
            );
            setCreateOpen(false);
            flashFeedback(
              `产品版本 ${created.key} 已创建并进入 活跃支持 状态。`,
            );
            await load();
          }}
        />
      )}

      {editTarget && (
        <EditVersionDialog
          tagged={editTarget}
          isDefault={editTarget.version.versionId === defaultId}
          onClose={() => setEditTarget(null)}
          onSave={async (input, etag) => {
            const tagged = await admin.updateVersion(
              editTarget.version.versionId,
              input,
              etag,
            );
            setEditTarget(null);
            flashFeedback(
              tagged.value.status === "archived"
                ? `${tagged.value.key} 已归档：冻结终态，读取与既有引用保持有效。`
                : `${tagged.value.key} 已更新。`,
            );
            await load();
          }}
          onStale={async () => {
            // 412：并发已修改。取最新表示重建编辑基准。
            const tagged = await admin.getVersion(editTarget.version.versionId);
            setEditTarget({ version: tagged.value, etag: tagged.etag });
          }}
        />
      )}

      {detailTarget && (
        <EditorDialog
          title={`版本详情 · ${detailTarget.key}`}
          onClose={() => setDetailTarget(null)}
        >
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-[96px_1fr] gap-y-2 text-xs">
              <span className="text-slate-500">版本标识</span>
              <span className="font-mono font-semibold">
                {detailTarget.key}
              </span>
              <span className="text-slate-500">显示名称</span>
              <span>{detailTarget.name}</span>
              <span className="text-slate-500">适用状态</span>
              <span>
                <span
                  className={`inline-flex rounded font-medium border px-2 py-0.5 ${STATUS_CHIP[detailTarget.status]}`}
                >
                  {versionStatusLabel(detailTarget.status)}
                </span>
              </span>
              <span className="text-slate-500">versionId</span>
              <span className="font-mono text-[11px] text-slate-500 break-all">
                {detailTarget.versionId}
              </span>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 leading-relaxed">
              已归档为<strong>冻结终态</strong>
              ：一切写操作（含改名与状态回退）被拒绝，读取与既有内容引用保持有效；恢复不在产品范围内。
            </div>
            <button
              className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium w-full"
              onClick={() => setDetailTarget(null)}
            >
              关闭
            </button>
          </div>
        </EditorDialog>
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

interface TaggedVersion {
  version: CoreProjectVersion;
  etag: string;
}

/** 新建产品版本右侧抽屉（key 创建后不可变；契约无 description/初始默认/Site 输入）。 */
function CreateVersionDrawer({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (
    input: { key: string; name: string },
    idempotencyKey: string,
  ) => Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const keyValid = VERSION_KEY_PATTERN.test(key);
  const canSubmit = keyValid && name.trim().length > 0 && !submitting;

  const doCreate = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate(
        { key: key.trim(), name: name.trim() },
        crypto.randomUUID(),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/30 backdrop-blur-[1px] flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="新建产品版本"
        className="w-[420px] max-w-[90vw] h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col"
      >
        <header className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Icon name="deployed_code" size={18} className="text-brand-600" />
            新建产品版本
          </h2>
          <button
            type="button"
            aria-label="关闭抽屉"
            className="text-slate-400 hover:text-slate-600"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>
        <form
          className="flex-1 overflow-auto p-5 space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void doCreate();
          }}
          noValidate
        >
          {error && (
            <div
              className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
              role="alert"
            >
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          <div>
            <label
              htmlFor="version-key-input"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              版本标识 (Identifier) <span className="text-rose-500">*</span>
            </label>
            <input
              id="version-key-input"
              autoFocus
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="例如 v3.1"
              className={`w-full px-3 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 ${
                key && !keyValid
                  ? "border-rose-300 bg-rose-50"
                  : "border-slate-300"
              }`}
            />
            <p className="text-[11px] text-slate-400 mt-1">
              版本标识支持创建前自定义编辑，创建后将作为元数据键一键锁定（同项目唯一、不可变）。
            </p>
            {key && !keyValid && (
              <p className="text-[11px] text-rose-600 mt-1">
                形状要求：1-64 位，字母或数字开头，仅含字母、数字与 . _ -
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor="version-name-input"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              显示名称 (Display Name) <span className="text-rose-500">*</span>
            </label>
            <input
              id="version-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 AirPLM 3.1 智造协同版"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
            />
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-500 leading-relaxed">
            新版本固定进入<strong> 活跃支持 </strong>
            状态；不存在初始状态、发布站点关联或“设为默认”输入。需要设为默认时，在列表中对该版本执行
            “设为默认”。
          </div>
          <div className="p-3 bg-brand-50 border border-brand-200 rounded-lg text-[11px] text-brand-800 leading-relaxed">
            <Icon name="info" size={12} className="inline mr-1 -mt-0.5" />
            产品版本为独立分类元数据标签，并非 Git
            分支或继承模型，不引发自动合并或代码级冲突。
          </div>
        </form>
        <footer className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2">
          <button
            type="button"
            className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold disabled:opacity-40"
            onClick={() => void doCreate()}
          >
            {submitting ? "创建中…" : "确认创建"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** 改名 + 单向状态推进（强 If-Match；archived 版本不可进入本弹窗）。 */
function EditVersionDialog({
  tagged,
  isDefault,
  onClose,
  onSave,
  onStale,
}: {
  tagged: TaggedVersion;
  isDefault: boolean;
  onClose: () => void;
  onSave: (
    input: { name?: string; status?: VersionStatus },
    etag: string,
  ) => Promise<void>;
  onStale: () => Promise<void>;
}) {
  const version = tagged.version;
  const [name, setName] = useState(version.name);
  const [statusTarget, setStatusTarget] = useState<VersionStatus | "keep">(
    "keep",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = nextVersionStatuses(version.status);
  const dirty = name.trim() !== version.name || statusTarget !== "keep";
  const archivingDefault = statusTarget === "archived" && isDefault;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty || submitting) return;
    setSubmitting(true);
    setError(null);
    const input: { name?: string; status?: VersionStatus } = {};
    if (name.trim() !== version.name) input.name = name.trim();
    if (statusTarget !== "keep") input.status = statusTarget;
    try {
      await onSave(input, tagged.etag);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(err instanceof Error ? err.message : String(err));
      if (status === 412) {
        // 并发已修改：加载最新表示作为新基准，表单回到未保存状态。
        await onStale();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EditorDialog title={`编辑版本 · ${version.key}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        {error && (
          <div
            className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
            role="alert"
          >
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        <div>
          <label
            htmlFor="edit-version-key"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            版本标识
          </label>
          <input
            id="edit-version-key"
            disabled
            value={version.key}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-500"
          />
          <p className="text-[11px] text-slate-400 mt-1">
            key 创建后不可变；“改标识”只能新建版本（既有适用性引用其精确身份）。
          </p>
        </div>
        <div>
          <label
            htmlFor="edit-version-name"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            显示名称
          </label>
          <input
            id="edit-version-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
          />
        </div>
        <div>
          <label
            htmlFor="edit-version-status"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            状态推进（单向）
          </label>
          <select
            id="edit-version-status"
            value={statusTarget}
            onChange={(e) =>
              setStatusTarget(e.target.value as VersionStatus | "keep")
            }
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
          >
            <option value="keep">
              保持 {versionStatusLabel(version.status)}
            </option>
            {targets.map((t) => (
              <option key={t} value={t}>
                推进到 {versionStatusLabel(t)}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-400 mt-1">
            仅允许
            活跃支持→维护中→已归档（或直接归档）；逆向流转与恢复不被支持。
          </p>
          {archivingDefault && (
            <p className="text-[11px] text-rose-600 mt-1">
              该版本是当前默认版本：先在项目设置中清除或切换默认，再归档。
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!dirty || submitting || archivingDefault}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold disabled:opacity-40"
          >
            {submitting ? "保存中…" : "保存修改"}
          </button>
        </div>
      </form>
    </EditorDialog>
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
          凭证仅用于当前页面内存。版本注册表与项目设置按当前项目上下文加载。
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
