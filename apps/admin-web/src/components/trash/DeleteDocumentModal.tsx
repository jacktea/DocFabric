import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  ConsoleIcon,
  RadioGroup,
  RadioGroupItem,
  Skeleton,
} from "@docfabric/ui";
import { HelpTip, ModalDialog, StatusBadge } from "../patterns/index.ts";
import {
  describeSiteBindingKind,
  TrashServiceError,
  type ApiDefinitionDeletePreflight,
  type ChildrenDeletionStrategy,
  type DeleteApiDefinitionResult,
  type DeleteDocumentResult,
  type DocumentDeletePreflight,
  type SiteDeletionBinding,
  type TrashService,
} from "../../services/trashService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type { CoreApiDefinition } from "../../services/apiDefinitionService.ts";
import type { CoreFaq } from "../../services/faqService.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";

const SiteBindingsSection: React.FC<{
  bindings: SiteDeletionBinding[];
  canForceUnbindSites: boolean;
  forceUnbind: boolean;
  onToggleForce: (next: boolean) => void;
  assetLabel: "文档" | "API 文档";
}> = ({
  bindings,
  canForceUnbindSites,
  forceUnbind,
  onToggleForce,
  assetLabel,
}) => {
  if (bindings.length === 0) return null;
  const distinctSiteCount = new Set(bindings.map((b) => b.siteId)).size;

  return (
    <div
      className="space-y-2.5 rounded-lg border border-destructive-border bg-destructive-surface/40 p-3.5"
      data-testid="site-bindings-warning"
    >
      <div className="flex items-start gap-2 text-xs font-semibold text-destructive-surface-foreground">
        <ConsoleIcon name="warning" size={16} className="mt-0.5 shrink-0" />
        <span>
          当前{assetLabel}正被 {distinctSiteCount} 个活跃站点的草稿配置引用
        </span>
      </div>
      <ul className="space-y-1.5 text-xs">
        {bindings.map((binding, idx) => (
          <li
            key={`${binding.siteId}-${binding.bindingKind}-${binding.nodeId ?? ""}-${idx}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background/80 px-2.5 py-1.5"
          >
            <div className="min-w-0">
              <span className="font-medium text-foreground">
                {binding.siteName}
              </span>
              {binding.route && (
                <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                  {binding.route}
                </span>
              )}
            </div>
            <StatusBadge tone="warning">
              {describeSiteBindingKind(binding.bindingKind)}
            </StatusBadge>
          </li>
        ))}
      </ul>

      {canForceUnbindSites ? (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-destructive-border bg-background/90 p-2.5 text-xs">
          <Checkbox
            checked={forceUnbind}
            onCheckedChange={(checked) => onToggleForce(checked === true)}
            data-testid="force-unbind-checkbox"
          />
          <span className="leading-relaxed font-medium text-destructive-surface-foreground">
            强制删除，并自动从上述 {distinctSiteCount}{" "}
            个站点的草稿来源与导航配置中解除绑定（不影响当前线上已激活站点）
          </span>
        </label>
      ) : (
        <Alert variant="destructive" data-testid="force-unbind-blocked-notice">
          <ConsoleIcon name="lock" size={15} />
          <AlertDescription className="text-xs">
            你没有上述站点的管理权限，请联系项目管理员或站点负责人解除绑定后再删除。
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};

export interface DeleteDocumentModalProps {
  open: boolean;
  documentId: string;
  documentTitle: string;
  slug?: string | null;
  locales?: string[];
  hasHistory?: boolean;
  etag?: string;
  loadLatestEtag?: () => Promise<string>;
  trashService?: TrashService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onDeleted: (
    result: DeleteDocumentResult,
    strategy: ChildrenDeletionStrategy,
  ) => void;
}

export const DeleteDocumentModal: React.FC<DeleteDocumentModalProps> = ({
  open,
  documentId,
  documentTitle,
  slug,
  locales = [],
  hasHistory = false,
  etag: initialEtag,
  loadLatestEtag,
  trashService: injectedService,
  fallbackFocusElement,
  onClose,
  onDeleted,
}) => {
  const consoleServices = useConsoleServices();
  const service = injectedService ?? consoleServices.trash;
  const [strategy, setStrategy] = useState<ChildrenDeletionStrategy>("promote");
  const [preflight, setPreflight] = useState<DocumentDeletePreflight | null>(
    null,
  );
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [forceUnbind, setForceUnbind] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [etagConflict, setEtagConflict] = useState(false);
  const [currentEtag, setCurrentEtag] = useState(initialEtag ?? "");

  useEffect(() => {
    setCurrentEtag(initialEtag ?? "");
  }, [initialEtag]);

  const loadPreflight = useCallback(
    async (nextStrategy: ChildrenDeletionStrategy, refreshEtag = false) => {
      setPreflightLoading(true);
      setPreflightError(null);
      try {
        const [pf, latestEtag] = await Promise.all([
          service.getDocumentDeletePreflight(documentId, nextStrategy),
          refreshEtag && loadLatestEtag
            ? loadLatestEtag()
            : Promise.resolve(null),
        ]);
        setPreflight(pf);
        if (latestEtag) {
          setCurrentEtag(latestEtag);
        }
        setEtagConflict(false);
      } catch (err) {
        setPreflightError(
          err instanceof Error ? err.message : "加载删除影响预检失败",
        );
      } finally {
        setPreflightLoading(false);
      }
    },
    [documentId, loadLatestEtag, service],
  );

  useEffect(() => {
    if (!open) return;
    setStrategy("promote");
    setForceUnbind(false);
    setSubmitError(null);
    setEtagConflict(false);
    void loadPreflight("promote", !initialEtag);
  }, [open, documentId, initialEtag, loadPreflight]);

  if (!open) return null;

  const hasBindings = (preflight?.activeSiteBindings.length ?? 0) > 0;
  const blockedBySiteBindings =
    hasBindings && (!preflight?.canForceUnbindSites || !forceUnbind);
  const blockedByHiddenDescendants =
    strategy === "cascade" &&
    Boolean(preflight?.hasHiddenOrUnauthorizedDescendants);
  const canConfirm =
    !preflightLoading &&
    !preflightError &&
    preflight !== null &&
    !submitting &&
    !blockedBySiteBindings &&
    !blockedByHiddenDescendants;

  const handleStrategyChange = (next: ChildrenDeletionStrategy) => {
    setStrategy(next);
    setForceUnbind(false);
    setSubmitError(null);
    void loadPreflight(next);
  };

  const handleSubmit = async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    setSubmitError(null);
    setEtagConflict(false);
    try {
      const etagToUse =
        currentEtag || (loadLatestEtag ? await loadLatestEtag() : "");
      const res = await service.deleteDocument(documentId, etagToUse, {
        childrenStrategy: strategy,
        force: hasBindings ? forceUnbind : false,
      });
      notifyNavCountsChanged("documents");
      onDeleted(res, strategy);
    } catch (err) {
      if (err instanceof TrashServiceError) {
        if (err.status === 412) {
          setEtagConflict(true);
        } else if (err.code === "NODE_IN_USE") {
          setPreflight((prev) =>
            prev
              ? {
                  ...prev,
                  activeSiteBindings: err.bindings ?? prev.activeSiteBindings,
                  canForceUnbindSites:
                    err.canForceUnbindSites ?? prev.canForceUnbindSites,
                }
              : prev,
          );
        }
        setSubmitError(err.message);
      } else {
        setSubmitError(err instanceof Error ? err.message : "删除文档失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="删除文档"
      title={`删除文档「${documentTitle}」`}
      titleAction={
        <HelpTip
          label="查看删除说明"
          side="bottom"
          content="删除后将移入空间回收站，不会影响已激活的线上站点，可随时还原。"
        />
      }
      layout="panel"
      size="lg"
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={submitting}
            disabled={!canConfirm}
            data-testid="confirm-delete-document-btn"
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? "正在移入回收站…"
              : hasBindings && forceUnbind
                ? "强制移入回收站"
                : "移入回收站"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
              {documentTitle}
            </span>
            {locales.length > 0 && (
              <StatusBadge tone="neutral">{locales.length} 个语种</StatusBadge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span className="font-mono">{documentId}</span>
            {slug && <span className="font-mono">· /{slug}</span>}
            {locales.length > 0 && <span>· {locales.join(" / ")}</span>}
            {hasHistory && <span>· 含历史修订或已批准版本</span>}
          </div>
        </div>

        {preflightLoading && (
          <div className="space-y-2" data-testid="delete-preflight-loading">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}

        {preflightError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="space-y-2">
              <p>{preflightError}</p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void loadPreflight(strategy, true)}
              >
                <ConsoleIcon name="refresh" size={12} />
                重试预检
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {preflight && !preflightLoading && (
          <>
            {preflight.descendantCount > 0 && (
              <div
                className="space-y-2 rounded-lg border border-border bg-card p-3"
                data-testid="delete-children-strategy"
              >
                <div className="font-semibold text-foreground">
                  检测到 {preflight.descendantCount} 篇子文档，请选择处理方式：
                </div>
                <RadioGroup
                  value={strategy}
                  onValueChange={(value) =>
                    handleStrategyChange(value as ChildrenDeletionStrategy)
                  }
                  className="space-y-2"
                >
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-2.5">
                    <RadioGroupItem
                      value="promote"
                      id="delete-strategy-promote"
                      data-testid="strategy-promote-radio"
                    />
                    <div className="space-y-0.5">
                      <div className="font-medium text-foreground">
                        将 {preflight.directChildCount}{" "}
                        篇直接子文档上移至上一级（默认）
                      </div>
                      <div className="text-muted-foreground">
                        仅删除当前文档，保留所有子文档结构。
                      </div>
                    </div>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-2.5">
                    <RadioGroupItem
                      value="cascade"
                      id="delete-strategy-cascade"
                      data-testid="strategy-cascade-radio"
                    />
                    <div className="space-y-0.5">
                      <div className="font-medium text-foreground">
                        连同全部 {preflight.descendantCount}{" "}
                        篇子文档一并移入回收站
                      </div>
                      <div className="text-muted-foreground">
                        整棵子树一起移入回收站，可在空间回收站逐篇还原。
                      </div>
                    </div>
                  </label>
                </RadioGroup>
                {blockedByHiddenDescendants && (
                  <Alert
                    variant="destructive"
                    data-testid="cascade-unauthorized-warning"
                  >
                    <ConsoleIcon name="lock" size={15} />
                    <AlertDescription>
                      子树中包含你无权查看或编辑的子文档，无法执行级联删除；请改选「上移子文档」或联系空间管理员。
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )}

            {preflight.referencingDocumentCount > 0 && (
              <Alert data-testid="document-soft-references-info">
                <ConsoleIcon name="info" size={16} />
                <AlertTitle>存在站内引用提示（不阻断删除）</AlertTitle>
                <AlertDescription>
                  当前有 {preflight.referencingDocumentCount}{" "}
                  篇文档通过站内链接或段落引用指向本文档，删除后新构建时链接将自动降级为纯文本、段落引用显示占位。
                </AlertDescription>
              </Alert>
            )}

            <SiteBindingsSection
              bindings={preflight.activeSiteBindings}
              canForceUnbindSites={preflight.canForceUnbindSites}
              forceUnbind={forceUnbind}
              onToggleForce={setForceUnbind}
              assetLabel="文档"
            />
          </>
        )}

        {submitError && (
          <Alert
            variant="destructive"
            role="alert"
            data-testid="delete-document-error"
          >
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="space-y-2">
              <p>{submitError}</p>
              {etagConflict && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="delete-refresh-retry-btn"
                  onClick={() => void loadPreflight(strategy, true)}
                >
                  <ConsoleIcon name="refresh" size={12} />
                  刷新最新版本并重试
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};

export interface DeleteApiDefinitionModalProps {
  open: boolean;
  definition: CoreApiDefinition;
  etag?: string;
  loadLatestEtag?: () => Promise<string>;
  trashService?: TrashService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onDeleted: (result: DeleteApiDefinitionResult) => void;
}

export const DeleteApiDefinitionModal: React.FC<
  DeleteApiDefinitionModalProps
> = ({
  open,
  definition,
  etag: initialEtag,
  loadLatestEtag,
  trashService: injectedService,
  fallbackFocusElement,
  onClose,
  onDeleted,
}) => {
  const consoleServices = useConsoleServices();
  const service = injectedService ?? consoleServices.trash;
  const [preflight, setPreflight] =
    useState<ApiDefinitionDeletePreflight | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [forceUnbind, setForceUnbind] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [etagConflict, setEtagConflict] = useState(false);
  const [currentEtag, setCurrentEtag] = useState(initialEtag ?? "");

  useEffect(() => {
    setCurrentEtag(initialEtag ?? "");
  }, [initialEtag]);

  const loadPreflight = useCallback(
    async (refreshEtag = false) => {
      setPreflightLoading(true);
      setPreflightError(null);
      try {
        const [pf, latestEtag] = await Promise.all([
          service.getApiDefinitionDeletePreflight(definition.apiDefinitionId),
          refreshEtag && loadLatestEtag
            ? loadLatestEtag()
            : Promise.resolve(null),
        ]);
        setPreflight(pf);
        if (latestEtag) setCurrentEtag(latestEtag);
        setEtagConflict(false);
      } catch (err) {
        setPreflightError(
          err instanceof Error ? err.message : "加载 API 删除预检失败",
        );
      } finally {
        setPreflightLoading(false);
      }
    },
    [definition.apiDefinitionId, loadLatestEtag, service],
  );

  useEffect(() => {
    if (!open) return;
    setForceUnbind(false);
    setSubmitError(null);
    setEtagConflict(false);
    void loadPreflight(!initialEtag);
  }, [open, initialEtag, loadPreflight]);

  if (!open) return null;

  const hasBindings = (preflight?.activeSiteBindings.length ?? 0) > 0;
  const blockedBySiteBindings =
    hasBindings && (!preflight?.canForceUnbindSites || !forceUnbind);
  const canConfirm =
    !preflightLoading &&
    !preflightError &&
    preflight !== null &&
    !submitting &&
    !blockedBySiteBindings;

  const handleSubmit = async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    setSubmitError(null);
    setEtagConflict(false);
    try {
      const etagToUse =
        currentEtag || (loadLatestEtag ? await loadLatestEtag() : "");
      const res = await service.deleteApiDefinition(
        definition.apiDefinitionId,
        etagToUse,
        { force: hasBindings ? forceUnbind : false },
      );
      notifyNavCountsChanged("api");
      onDeleted(res);
    } catch (err) {
      if (err instanceof TrashServiceError) {
        if (err.status === 412) setEtagConflict(true);
        else if (err.code === "NODE_IN_USE") {
          setPreflight((prev) =>
            prev
              ? {
                  ...prev,
                  activeSiteBindings: err.bindings ?? prev.activeSiteBindings,
                  canForceUnbindSites:
                    err.canForceUnbindSites ?? prev.canForceUnbindSites,
                }
              : prev,
          );
        }
        setSubmitError(err.message);
      } else {
        setSubmitError(
          err instanceof Error ? err.message : "删除 API 定义失败",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="删除 API 文档"
      title={`删除 API 文档「${definition.name}」`}
      titleAction={
        <HelpTip
          label="查看删除说明"
          side="bottom"
          content="删除后将移入项目 API 回收站并立即释放内部标识（slug）；不会影响已激活的线上站点与历史发布快照，可随时还原。"
        />
      }
      layout="panel"
      size="lg"
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={submitting}
            disabled={!canConfirm}
            data-testid="confirm-delete-api-btn"
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? "正在移入回收站…"
              : hasBindings && forceUnbind
                ? "强制移入回收站"
                : "移入回收站"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
              {definition.name}
            </span>
            <StatusBadge tone="neutral">
              {definition.lifecycle === "archived" ? "已归档" : "使用中"}
            </StatusBadge>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span className="font-mono">{definition.slug}</span>
            <span>
              ·{" "}
              {preflight
                ? `${preflight.revisionCount} 个修订`
                : `${definition.revisionCount} 个修订`}
            </span>
          </div>
        </div>

        {preflightLoading && (
          <div className="space-y-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}

        {preflightError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="space-y-2">
              <p>{preflightError}</p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void loadPreflight(true)}
              >
                <ConsoleIcon name="refresh" size={12} />
                重试预检
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {preflight && !preflightLoading && (
          <>
            {preflight.referencingDocumentCount > 0 && (
              <Alert data-testid="api-soft-references-info">
                <ConsoleIcon name="info" size={16} />
                <AlertTitle>文档 apiRef 引用提示（不阻断删除）</AlertTitle>
                <AlertDescription>
                  当前有 {preflight.referencingDocumentCount} 篇文档通过{" "}
                  <span className="font-mono">apiRef</span> 引用了该
                  API，删除后下次站点构建前需在相关文档中移除或替换引用。
                </AlertDescription>
              </Alert>
            )}

            <SiteBindingsSection
              bindings={preflight.activeSiteBindings}
              canForceUnbindSites={preflight.canForceUnbindSites}
              forceUnbind={forceUnbind}
              onToggleForce={setForceUnbind}
              assetLabel="API 文档"
            />
          </>
        )}

        {submitError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="space-y-2">
              <p>{submitError}</p>
              {etagConflict && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void loadPreflight(true)}
                >
                  <ConsoleIcon name="refresh" size={12} />
                  刷新最新版本并重试
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};

export interface DeleteFaqModalProps {
  open: boolean;
  faq: CoreFaq;
  question: string;
  etag?: string;
  loadLatestEtag?: () => Promise<string>;
  trashService?: TrashService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onDeleted: () => void;
}

export const DeleteFaqModal: React.FC<DeleteFaqModalProps> = ({
  open,
  faq,
  question,
  etag: initialEtag,
  loadLatestEtag,
  trashService: injectedService,
  fallbackFocusElement,
  onClose,
  onDeleted,
}) => {
  const consoleServices = useConsoleServices();
  const service = injectedService ?? consoleServices.trash;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [etagConflict, setEtagConflict] = useState(false);
  const [currentEtag, setCurrentEtag] = useState(initialEtag ?? "");

  useEffect(() => {
    setCurrentEtag(initialEtag ?? "");
  }, [initialEtag]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    setEtagConflict(false);
    if (!initialEtag && loadLatestEtag) {
      void loadLatestEtag()
        .then((next) => {
          if (live) setCurrentEtag(next);
        })
        .catch(() => {
          if (live) {
            setError(
              "未能预先获取最新版本标识；提交时如提示内容已更新，请按提示刷新后重试。",
            );
          }
        });
    }
    return () => {
      live = false;
    };
  }, [open, initialEtag, loadLatestEtag]);

  if (!open) return null;

  const hasHistory = Boolean(
    faq.variants?.some(
      (v) => v.approvedRevision !== null || v.reviewRevision !== null,
    ),
  );

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    setEtagConflict(false);
    try {
      const etagToUse =
        currentEtag || (loadLatestEtag ? await loadLatestEtag() : "");
      await service.deleteFaq(faq.faqId, etagToUse);
      notifyNavCountsChanged("faq");
      onDeleted();
    } catch (err) {
      if (err instanceof TrashServiceError && err.status === 412) {
        setEtagConflict(true);
      }
      setError(err instanceof Error ? err.message : "删除 FAQ 失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="删除 FAQ"
      title="删除 FAQ"
      titleAction={
        <HelpTip
          label="查看删除说明"
          side="bottom"
          content="删除后将移入项目 FAQ 回收站，不会影响已激活的线上站点，可随时还原。"
        />
      }
      layout="panel"
      size="md"
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={submitting}
            disabled={submitting}
            data-testid="confirm-delete-faq-btn"
            onClick={() => void handleConfirm()}
          >
            {submitting ? "正在移入回收站…" : "移入回收站"}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5 text-xs">
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
          <div className="font-semibold text-sm text-foreground [overflow-wrap:anywhere]">
            {question}
          </div>
          <div className="text-muted-foreground">
            {faq.locales.length} 个语种（{faq.locales.join(" / ")}）
            {hasHistory ? " · 含历史修订或已批准版本" : ""}
          </div>
        </div>
        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="space-y-2">
              <p>{error}</p>
              {etagConflict && loadLatestEtag && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void loadLatestEtag()
                      .then((next) => {
                        setCurrentEtag(next);
                        setError(null);
                        setEtagConflict(false);
                      })
                      .catch(() => {
                        setError("刷新最新版本标识失败，请稍后重试。");
                      });
                  }}
                >
                  <ConsoleIcon name="refresh" size={12} />
                  刷新最新版本
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};
