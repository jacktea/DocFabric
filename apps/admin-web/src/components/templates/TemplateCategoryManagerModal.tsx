import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Input,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  HelpTip,
  ModalDialog,
} from "../patterns/index.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplateCategoryItem,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";

export interface TemplateCategoryManagerModalProps {
  projectId: string;
  canManage: boolean;
  readOnlyReason?: string | null;
  service?: DocumentTemplateService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onChanged: () => void;
}

export function TemplateCategoryManagerModal({
  projectId,
  canManage,
  readOnlyReason,
  service: injectedService,
  fallbackFocusElement,
  onClose,
  onChanged,
}: TemplateCategoryManagerModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const [categories, setCategories] = useState<DocumentTemplateCategoryItem[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [newName, setNewName] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingEtag, setEditingEtag] = useState("");
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    category: DocumentTemplateCategoryItem;
    etag: string;
  } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError("");
      try {
        const items = await service.listCategories(projectId, signal);
        if (signal?.aborted) return;
        setCategories(items);
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(
          err instanceof Error ? err.message : "无法读取模板分类列表。",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [service, projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const builtinCategories = categories.filter((c) => c.source === "builtin");
  const customCategories = categories.filter((c) => c.source === "project");

  const handleCreate = async () => {
    if (!canManage || createBusy) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("请输入分类名称。");
      return;
    }
    setCreateBusy(true);
    setError("");
    try {
      await service.createCategory(projectId, { name: trimmed });
      setNewName("");
      toast.success(`已新增模板分类「${trimmed}」`);
      await load();
      onChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "新增分类失败，请稍后重试。",
      );
    } finally {
      setCreateBusy(false);
    }
  };

  const startRename = async (category: DocumentTemplateCategoryItem) => {
    if (!canManage || rowBusyId) return;
    setRowBusyId(category.categoryId);
    setError("");
    try {
      const tagged = await service.getCategory(projectId, category.categoryId);
      setEditingId(category.categoryId);
      setEditingName(tagged.value.name);
      setEditingEtag(tagged.etag);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取分类最新信息。");
    } finally {
      setRowBusyId(null);
    }
  };

  const submitRename = async (category: DocumentTemplateCategoryItem) => {
    if (!canManage || rowBusyId) return;
    const trimmed = editingName.trim();
    if (!trimmed) {
      setError("分类名称不能为空。");
      return;
    }
    setRowBusyId(category.categoryId);
    setError("");
    try {
      await service.updateCategory(
        projectId,
        category.categoryId,
        { name: trimmed, sortOrder: category.sortOrder },
        editingEtag,
      );
      setEditingId(null);
      setEditingName("");
      setEditingEtag("");
      toast.success(`已重命名分类为「${trimmed}」`);
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "重命名分类失败，请重试。");
    } finally {
      setRowBusyId(null);
    }
  };

  const openDelete = async (category: DocumentTemplateCategoryItem) => {
    if (!canManage || rowBusyId) return;
    setRowBusyId(category.categoryId);
    setError("");
    try {
      const tagged = await service.getCategory(projectId, category.categoryId);
      setDeleteTarget({ category: tagged.value, etag: tagged.etag });
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取分类最新信息。");
    } finally {
      setRowBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true);
    setError("");
    try {
      await service.deleteCategory(
        projectId,
        deleteTarget.category.categoryId,
        deleteTarget.etag,
      );
      toast.success(
        `已删除分类「${deleteTarget.category.name}」，关联模板已归回「自定义」`,
      );
      setDeleteTarget(null);
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除分类失败，请重试。");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <>
      <ModalDialog
        label="管理模板分类"
        title="管理模板分类"
        titleAction={
          <HelpTip
            side="bottom"
            content="项目自定义分类用于组织本项目的文档模板；内置 5 个分类为只读。删除自定义分类时，关联模板将自动归回「自定义」，不会删除模板本身。"
          />
        }
        layout="panel"
        size="lg"
        showCloseButton={!createBusy && !deleteBusy}
        fallbackFocusElement={fallbackFocusElement}
        onClose={() => {
          if (!createBusy && !deleteBusy) onClose();
        }}
        footer={
          <Button
            type="button"
            variant="outline"
            disabled={createBusy || deleteBusy}
            onClick={onClose}
          >
            关闭
          </Button>
        }
      >
        <div
          className="space-y-4"
          data-testid="template-category-manager-modal"
        >
          {!canManage && readOnlyReason && (
            <Alert variant="warning" role="status">
              <ConsoleIcon name="lock" size={16} />
              <AlertDescription className="text-xs">
                {readOnlyReason}
              </AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="text-xs break-words">
                {error}
              </AlertDescription>
            </Alert>
          )}

          {canManage && (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreate();
              }}
              data-testid="template-category-create-form"
            >
              <Input
                value={newName}
                maxLength={60}
                disabled={createBusy}
                aria-label="新分类名称"
                placeholder="输入新分类名称（最多 60 字）"
                data-testid="template-category-new-name"
                onChange={(event) => setNewName(event.target.value)}
              />
              <Button
                type="submit"
                loading={createBusy}
                disabled={!newName.trim()}
                data-testid="template-category-create-submit"
              >
                新增分类
              </Button>
            </form>
          )}

          {loading ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载模板分类…"
            />
          ) : loadError ? (
            <AsyncState
              state="error"
              variant="compact"
              error={{ message: loadError, err: loadError }}
              primaryAction={{ label: "重试", onClick: () => void load() }}
            />
          ) : (
            <div className="space-y-4">
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-muted-foreground">
                  自定义分类（{customCategories.length}）
                </h3>
                {customCategories.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                    暂无自定义分类，可在上方输入名称创建。
                  </p>
                ) : (
                  <ul
                    className="divide-y divide-border rounded-lg border border-border"
                    data-testid="template-custom-category-list"
                  >
                    {customCategories.map((category) => {
                      const isEditing = editingId === category.categoryId;
                      const busy = rowBusyId === category.categoryId;
                      return (
                        <li
                          key={category.categoryId}
                          data-testid={`template-category-row-${category.categoryId}`}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                        >
                          {isEditing ? (
                            <form
                              className="flex min-w-0 flex-1 items-center gap-2"
                              onSubmit={(event) => {
                                event.preventDefault();
                                void submitRename(category);
                              }}
                            >
                              <Input
                                value={editingName}
                                maxLength={60}
                                disabled={busy}
                                aria-label="编辑分类名称"
                                data-testid={`template-category-rename-input-${category.categoryId}`}
                                onChange={(event) =>
                                  setEditingName(event.target.value)
                                }
                              />
                              <Button
                                type="submit"
                                size="xs"
                                loading={busy}
                                data-testid={`template-category-rename-save-${category.categoryId}`}
                              >
                                保存
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  setEditingId(null);
                                  setEditingName("");
                                  setEditingEtag("");
                                }}
                              >
                                取消
                              </Button>
                            </form>
                          ) : (
                            <>
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {category.name}
                                </span>
                                <Badge
                                  variant="outline"
                                  className="text-[11px]"
                                >
                                  {category.templateCount} 个模板
                                </Badge>
                              </div>
                              {canManage && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    disabled={Boolean(rowBusyId)}
                                    data-testid={`template-category-rename-${category.categoryId}`}
                                    onClick={() => void startRename(category)}
                                  >
                                    重命名
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    disabled={Boolean(rowBusyId)}
                                    className="text-destructive hover:text-destructive"
                                    data-testid={`template-category-delete-${category.categoryId}`}
                                    onClick={() => void openDelete(category)}
                                  >
                                    删除
                                  </Button>
                                </div>
                              )}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-muted-foreground">
                  内置分类（只读）
                </h3>
                <ul
                  className="divide-y divide-border rounded-lg border border-border bg-muted/20"
                  data-testid="template-builtin-category-list"
                >
                  {builtinCategories.map((category) => (
                    <li
                      key={category.categoryId}
                      data-testid={`template-category-row-${category.categoryId}`}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-sm text-foreground">
                          {category.name}
                        </span>
                        <Badge variant="outline" className="text-[11px]">
                          {category.templateCount} 个模板
                        </Badge>
                      </div>
                      <Badge variant="secondary" className="text-[11px]">
                        内置只读
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          )}
        </div>
      </ModalDialog>

      <ConfirmAction
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeleteTarget(null);
        }}
        title="删除模板分类"
        description={
          deleteTarget
            ? `确认删除分类「${deleteTarget.category.name}」？删除后，该分类下的 ${deleteTarget.category.templateCount} 个模板将自动归回「自定义」分类，不会删除模板本身。`
            : ""
        }
        confirmLabel="确认删除"
        confirmVariant="destructive"
        confirming={deleteBusy}
        onConfirm={() => void confirmDelete()}
      />
    </>
  );
}
