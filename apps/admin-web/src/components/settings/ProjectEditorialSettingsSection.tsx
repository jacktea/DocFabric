import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Textarea,
  toast,
} from "@docfabric/ui";
import type {
  ProjectAdminService,
  ProjectEditorialSettings,
  RejectionTemplate,
  UnresolvedAnnotationPolicy,
} from "../../services/projectAdminService.ts";
import type { Tagged } from "../../services/editorService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  AsyncState,
  FormActions,
  FormField,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  MAX_REJECTION_TEMPLATES,
  REJECTION_TEMPLATE_BODY_MAX,
  REJECTION_TEMPLATE_TITLE_MAX,
  UNRESOLVED_POLICY_OPTIONS,
  createRejectionTemplate,
  defaultRejectionTemplatesForProject,
  isEditorialSettingsDirty,
  validateRejectionTemplates,
} from "./editorialSettingsModel.ts";

export interface ProjectEditorialSettingsSectionProps {
  projectId: string;
  isAdmin: boolean;
  isArchived: boolean;
  service?: ProjectAdminService;
  demo?: boolean;
  resetSignal?: number;
  onDirtyChange?: (dirty: boolean) => void;
}

export function ProjectEditorialSettingsSection({
  projectId,
  isAdmin,
  isArchived,
  service,
  demo = false,
  resetSignal = 0,
  onDirtyChange,
}: ProjectEditorialSettingsSectionProps) {
  const consoleServices = useConsoleServices(demo);
  const effectiveService = service ?? consoleServices.projectAdmin;
  const writable = isAdmin && !isArchived;

  const [basis, setBasis] = useState<Tagged<ProjectEditorialSettings> | null>(
    null,
  );
  const [policy, setPolicy] = useState<UnresolvedAnnotationPolicy>("warn");
  const [templates, setTemplates] = useState<RejectionTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState("");
  const [error, setError] = useState("");
  const [conflicted, setConflicted] = useState(false);

  const applyBasis = useCallback((next: Tagged<ProjectEditorialSettings>) => {
    setBasis(next);
    setPolicy(next.value.unresolvedAnnotationPolicy);
    setTemplates(next.value.rejectionTemplates.map((item) => ({ ...item })));
    setConflicted(false);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setSavedMessage("");
    try {
      const tagged =
        await effectiveService.getProjectEditorialSettings(projectId);
      applyBasis(tagged);
    } catch (err) {
      setBasis(null);
      setError(
        err instanceof Error ? err.message : "无法加载项目编校与审阅设置。",
      );
    } finally {
      setLoading(false);
    }
  }, [effectiveService, projectId, applyBasis]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (resetSignal <= 0 || !basis) return;
    setPolicy(basis.value.unresolvedAnnotationPolicy);
    setTemplates(basis.value.rejectionTemplates.map((item) => ({ ...item })));
    setError("");
    setSavedMessage("");
  }, [resetSignal, basis]);

  const validation = useMemo(
    () => validateRejectionTemplates(templates),
    [templates],
  );

  const dirty = basis
    ? isEditorialSettingsDirty(basis.value, {
        unresolvedAnnotationPolicy: policy,
        rejectionTemplates: templates,
      })
    : false;

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const updateTemplate = (id: string, patch: Partial<RejectionTemplate>) => {
    setTemplates((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
    setSavedMessage("");
  };

  const moveTemplate = (index: number, delta: -1 | 1) => {
    setTemplates((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
    setSavedMessage("");
  };

  const handleCancel = () => {
    if (!basis) return;
    setPolicy(basis.value.unresolvedAnnotationPolicy);
    setTemplates(basis.value.rejectionTemplates.map((item) => ({ ...item })));
    setError("");
    setSavedMessage("");
  };

  const handleSave = async () => {
    if (
      !basis ||
      !writable ||
      !dirty ||
      saving ||
      conflicted ||
      !validation.ok
    ) {
      if (!validation.ok && validation.error) setError(validation.error);
      return;
    }
    setSaving(true);
    setError("");
    setSavedMessage("");
    try {
      const updated = await effectiveService.updateProjectEditorialSettings(
        projectId,
        {
          unresolvedAnnotationPolicy: policy,
          rejectionTemplates: validation.normalized,
        },
        basis.etag,
      );
      applyBasis(updated);
      setSavedMessage("编校与审阅设置已保存。");
      toast.success("编校与审阅设置已保存");
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(
        err instanceof Error ? err.message : "保存项目编校与审阅设置失败。",
      );
      if (status === 412) setConflicted(true);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Section
        id="project-editorial-settings-heading"
        title="编校与审阅"
        description="配置未解决批注的批准策略与项目级退回意见模板。"
      >
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载项目编校与审阅设置…"
        />
      </Section>
    );
  }

  if (!basis) {
    return (
      <Section
        id="project-editorial-settings-heading"
        title="编校与审阅"
        description="配置未解决批注的批准策略与项目级退回意见模板。"
      >
        <AsyncState
          state="error"
          variant="compact"
          error={{ message: error || "无法加载项目编校与审阅设置", err: null }}
          title="无法加载项目编校与审阅设置"
          primaryAction={{ label: "重试", onClick: () => void load() }}
        />
      </Section>
    );
  }

  return (
    <form
      noValidate
      data-testid="project-editorial-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
      className="space-y-3.5"
    >
      {!writable && (
        <Alert variant="info" role="status">
          <ConsoleIcon name="lock" size={16} />
          <AlertDescription className="text-xs">
            {isArchived
              ? "项目已归档，编校与审阅设置保持只读。"
              : "仅项目管理员可保存编校与审阅设置；当前角色可查看但不能修改。"}
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {conflicted
                ? "项目编校设置已被其他人修改，当前输入已保留；请重新载入最新设置。"
                : error}
            </span>
            {conflicted && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void load()}
              >
                重新载入最新设置
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <Section
        id="project-editorial-policy-heading"
        title="未解决批注批准策略"
        description="决定审阅人批准修订时如何处理当前语种尚未解决的批注。"
        actions={
          <StatusBadge tone={policy === "block" ? "warning" : "neutral"}>
            {UNRESOLVED_POLICY_OPTIONS.find((item) => item.value === policy)
              ?.label ?? "提示后允许（默认）"}
          </StatusBadge>
        }
      >
        <div className="space-y-3">
          <FormField
            id="settings-editorial-policy"
            label="批准策略"
            description={
              UNRESOLVED_POLICY_OPTIONS.find((item) => item.value === policy)
                ?.description
            }
          >
            {(controlProps) => (
              <SelectControl
                id={controlProps.id}
                value={policy}
                disabled={!writable}
                onChange={(value) => {
                  setPolicy(value as UnresolvedAnnotationPolicy);
                  setSavedMessage("");
                }}
                className="w-full max-w-md"
                options={UNRESOLVED_POLICY_OPTIONS.map((item) => ({
                  value: item.value,
                  label: item.label,
                }))}
              />
            )}
          </FormField>
          <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
            策略为「阻止批准」时，只要当前语种存在未解决批注，批准请求会被服务端强制拒绝；审阅人需先解决全部未解决批注。默认「提示后允许」保持与其他项目一致的体验。
          </div>
        </div>
      </Section>

      <Section
        id="project-editorial-templates-heading"
        title="驳回意见模板"
        description="供退回修改弹窗一键填入并继续编辑；最多 20 条，仅项目管理员可维护。"
        actions={
          <StatusBadge
            tone={
              templates.length > MAX_REJECTION_TEMPLATES ? "danger" : "neutral"
            }
          >
            {templates.length} / {MAX_REJECTION_TEMPLATES}
          </StatusBadge>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                !writable || templates.length >= MAX_REJECTION_TEMPLATES
              }
              data-testid="editorial-template-add-btn"
              onClick={() => {
                setTemplates((prev) => [...prev, createRejectionTemplate()]);
                setSavedMessage("");
              }}
            >
              <ConsoleIcon name="add" size={14} />
              添加模板
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                !writable ||
                templates.length > 0 ||
                templates.length + 4 > MAX_REJECTION_TEMPLATES
              }
              data-testid="editorial-template-defaults-btn"
              title={
                templates.length > 0
                  ? "仅在模板为空时可填入内置默认模板"
                  : "填入 4 条常用驳回意见模板"
              }
              onClick={() => {
                setTemplates(defaultRejectionTemplatesForProject());
                setSavedMessage("");
              }}
            >
              填入内置 4 条默认模板
            </Button>
          </div>

          {!validation.ok && validation.error && (
            <Alert variant="warning" role="status">
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription className="text-xs">
                {validation.error}
              </AlertDescription>
            </Alert>
          )}

          {templates.length === 0 ? (
            <div
              data-testid="editorial-template-empty"
              className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground"
            >
              暂未配置项目驳回意见模板；退回修改弹窗会自动展示 4
              条内置常用文案，也可点击上方按钮保存为项目模板。
            </div>
          ) : (
            <ol className="space-y-2.5">
              {templates.map((template, index) => (
                <li
                  key={template.id}
                  data-testid={`editorial-template-item-${index}`}
                  className="rounded-lg border border-border bg-card p-3"
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      模板 #{index + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={!writable || index === 0}
                        aria-label={`上移模板 ${index + 1}`}
                        data-testid={`editorial-template-up-${index}`}
                        onClick={() => moveTemplate(index, -1)}
                      >
                        <ConsoleIcon name="expand_less" size={14} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={!writable || index === templates.length - 1}
                        aria-label={`下移模板 ${index + 1}`}
                        data-testid={`editorial-template-down-${index}`}
                        onClick={() => moveTemplate(index, 1)}
                      >
                        <ConsoleIcon name="expand_more" size={14} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={!writable}
                        aria-label={`删除模板 ${index + 1}`}
                        data-testid={`editorial-template-delete-${index}`}
                        onClick={() => {
                          setTemplates((prev) =>
                            prev.filter((item) => item.id !== template.id),
                          );
                          setSavedMessage("");
                        }}
                      >
                        <ConsoleIcon name="delete" size={14} />
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                    <FormField
                      id={`editorial-template-title-${index}`}
                      label="标题"
                      description={`${template.title.length} / ${REJECTION_TEMPLATE_TITLE_MAX}`}
                    >
                      {(controlProps) => (
                        <Input
                          {...controlProps}
                          value={template.title}
                          maxLength={REJECTION_TEMPLATE_TITLE_MAX + 20}
                          disabled={!writable}
                          onChange={(event) =>
                            updateTemplate(template.id, {
                              title: event.target.value,
                            })
                          }
                        />
                      )}
                    </FormField>
                    <FormField
                      id={`editorial-template-body-${index}`}
                      label="退回理由正文"
                      description={`${template.body.length} / ${REJECTION_TEMPLATE_BODY_MAX}`}
                    >
                      {(controlProps) => (
                        <Textarea
                          {...controlProps}
                          rows={3}
                          value={template.body}
                          maxLength={REJECTION_TEMPLATE_BODY_MAX + 40}
                          disabled={!writable}
                          onChange={(event) =>
                            updateTemplate(template.id, {
                              body: event.target.value,
                            })
                          }
                          className="resize-y text-xs leading-relaxed"
                        />
                      )}
                    </FormField>
                  </div>
                </li>
              ))}
            </ol>
          )}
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
        submitDisabled={!dirty || saving || conflicted || !validation.ok}
        onCancel={handleCancel}
        status={
          saving
            ? "正在保存编校与审阅设置…"
            : savedMessage
              ? savedMessage
              : undefined
        }
      />
    </form>
  );
}
