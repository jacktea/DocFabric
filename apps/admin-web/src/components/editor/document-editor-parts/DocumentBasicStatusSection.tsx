import type { DocumentPropertiesPanelProps as PanelProps } from "./DocumentPropertiesPanel.tsx";
import { Button } from "@docfabric/ui/components/button";
import {
  ConsoleIcon,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
} from "@docfabric/ui";
import { StatusBadge } from "../../patterns/index.ts";
import { formatTrashDateTime } from "../../trash/trashFormatters.ts";
import { stateNames } from "./documentEditorConstants.ts";

export function DocumentBasicStatusSection({ props }: { props: PanelProps }) {
  const {
    d,
    deletedVariantsExpanded,
    onDocumentMutated,
    onSwitchLocale,
    orderedVariants,
    previewMode,
    purgeVariantBusy,
    refresh,
    renderDocumentAiMenu,
    restoreVariantBusyLocale,
    s,
    setDeleteVariantTarget,
    setDeletedVariantsExpanded,
    setModal,
    setNotice,
    setPurgeDeletedVariantTarget,
    setPurgeVariantError,
    setRestoreVariantBusyLocale,
    setSelectedBaseRev,
    setSelectedReviewKind,
    setSelectedReviewRev,
    setSelectedReviewView,
    setViewMode,
    trashService,
  } = props;
  return (
    <>
      {/* SECTION 1: 基础状态 */}
      <div className="space-y-4 mb-6">
        <div className="editor-properties-label">基础状态</div>
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">编校状态</span>
          <span
            data-testid="editorial-badge"
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
              s.snapshot.frozen ||
              s.snapshot.editorial.value.editorialState === "archived"
                ? "bg-muted text-muted-foreground border-border"
                : s.snapshot.editorial.value.editorialState === "in_review"
                  ? "bg-info-surface text-info-surface-foreground border-info-border"
                  : s.snapshot.editorial.value.editorialState === "approved"
                    ? "bg-success-surface text-success-surface-foreground border-success-border"
                    : "bg-warning-surface text-warning-surface-foreground border-warning-border"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                s.snapshot.frozen ||
                s.snapshot.editorial.value.editorialState === "archived"
                  ? "bg-muted-foreground"
                  : s.snapshot.editorial.value.editorialState === "in_review"
                    ? "bg-info"
                    : s.snapshot.editorial.value.editorialState === "approved"
                      ? "bg-success"
                      : "bg-warning"
              }`}
            />
            {stateNames[s.snapshot.editorial.value.editorialState] ?? "草稿"}
          </span>
        </div>
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">当前生效修订</span>
            <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
              {s.snapshot.draft.value.approvedRevision
                ? `修订 #${s.snapshot.draft.value.approvedRevision}`
                : "无 (尚未批准)"}
            </span>
          </div>
          {s.approvedRevision !== null && s.hasUnapprovedChanges && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-xs text-warning-surface-foreground">
              <span>草稿相对修订 #{s.approvedRevision} 有未提审修改</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-auto shrink-0 px-1 py-0 text-xs font-semibold underline hover:opacity-80"
                onClick={() => {
                  setSelectedReviewKind("draft");
                  setSelectedReviewRev(undefined);
                  setSelectedBaseRev(s.approvedRevision ?? undefined);
                  setSelectedReviewView("diff");
                  setViewMode("review");
                }}
              >
                对比
              </Button>
            </div>
          )}
        </div>
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">语言变体</span>
            <span className="font-semibold text-foreground">{d.locale}</span>
          </div>
          <div
            className="space-y-1.5 mt-1"
            data-testid="properties-locale-list"
          >
            <TooltipProvider delayDuration={150}>
              {orderedVariants.map((v) => {
                const active = v.locale === d.locale;
                const canDeleteVariant =
                  s.writable &&
                  !previewMode &&
                  !s.offline &&
                  orderedVariants.length > 1;
                const deleteReason =
                  orderedVariants.length <= 1
                    ? "至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」"
                    : !s.writable
                      ? "只读或已归档状态不可删除语种"
                      : `删除该语言 (${v.locale})`;
                return (
                  <div
                    key={v.locale}
                    className="flex items-center justify-between gap-1"
                  >
                    <Button
                      variant={active ? "default" : "outline"}
                      size="xs"
                      type="button"
                      aria-current={active ? "page" : undefined}
                      className={
                        active
                          ? "min-w-0 flex-1 justify-start text-xs font-semibold cursor-default shadow-xs hover:bg-primary"
                          : "min-w-0 flex-1 justify-start text-xs"
                      }
                      onClick={() => {
                        if (!active) onSwitchLocale?.(v.locale);
                      }}
                    >
                      <span className="truncate">
                        {v.locale}
                        {active && " (当前)"}
                      </span>
                    </Button>
                    {s.snapshot.actions.includes("edit") && !previewMode && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex shrink-0">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={!canDeleteVariant}
                              aria-label={`删除该语言 ${v.locale}`}
                              data-testid={`prop-delete-locale-${v.locale}`}
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() =>
                                setDeleteVariantTarget({
                                  locale: v.locale,
                                  title: v.title,
                                  editorialState: v.editorialState,
                                  approvedRevision: v.approvedRevision,
                                  reviewRevision: v.reviewRevision,
                                })
                              }
                            >
                              <ConsoleIcon name="delete" size={12} />
                            </Button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{deleteReason}</TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                );
              })}
            </TooltipProvider>
          </div>
          {s.writable && (
            <div className="mt-2 space-y-1.5">
              <Button
                variant="outline"
                size="xs"
                type="button"
                className="w-full border-dashed text-primary hover:bg-accent"
                onClick={() => setModal("add_variant")}
              >
                + 添加语言变体
              </Button>
              {renderDocumentAiMenu("properties")}
            </div>
          )}
          {(s.snapshot.document.deletedVariants?.length ?? 0) > 0 && (
            <div
              className="mt-3 rounded-lg border border-border bg-muted/40 p-2"
              data-testid="deleted-variants-section"
            >
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={deletedVariantsExpanded}
                onClick={() => setDeletedVariantsExpanded((prev) => !prev)}
                className="w-full justify-between px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                data-testid="toggle-deleted-variants-btn"
              >
                <span>
                  已删除语言（
                  {s.snapshot.document.deletedVariants?.length ?? 0}）
                </span>
                <ConsoleIcon
                  name={deletedVariantsExpanded ? "expand_less" : "expand_more"}
                  size={14}
                />
              </Button>
              {deletedVariantsExpanded && (
                <ul className="mt-2 space-y-2">
                  {(s.snapshot.document.deletedVariants ?? []).map((dv) => {
                    const restoring = restoreVariantBusyLocale === dv.locale;
                    return (
                      <li
                        key={dv.locale}
                        className="rounded-md border border-border bg-background p-2 space-y-1.5"
                        data-testid={`deleted-variant-item-${dv.locale}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <StatusBadge tone="neutral">{dv.locale}</StatusBadge>
                          <span className="text-xs text-muted-foreground">
                            {formatTrashDateTime(dv.deletedAt)}
                          </span>
                        </div>
                        <div className="truncate text-xs font-medium text-foreground">
                          {dv.title}
                        </div>
                        {s.writable && !previewMode && (
                          <div className="flex items-center gap-1.5 pt-0.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              loading={restoring}
                              disabled={
                                Boolean(restoreVariantBusyLocale) ||
                                purgeVariantBusy
                              }
                              data-testid={`restore-deleted-variant-${dv.locale}`}
                              onClick={() => {
                                setRestoreVariantBusyLocale(dv.locale);
                                void (async () => {
                                  try {
                                    const restored =
                                      await trashService.restoreDocumentVariant(
                                        d.documentId,
                                        dv.locale,
                                        s.snapshot.documentEtag,
                                      );
                                    s.snapshot.document = restored.value;
                                    if (restored.etag) {
                                      s.snapshot.documentEtag = restored.etag;
                                    }
                                    refresh();
                                    onDocumentMutated?.();
                                    const msg = `已恢复语言变体 ${dv.locale}（状态已回落为草稿）`;
                                    setNotice(msg);
                                    toast.success(msg);
                                  } catch (err) {
                                    setNotice(
                                      err instanceof Error
                                        ? err.message
                                        : "恢复语言变体失败",
                                    );
                                  } finally {
                                    setRestoreVariantBusyLocale(null);
                                  }
                                })();
                              }}
                            >
                              恢复
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={
                                Boolean(restoreVariantBusyLocale) ||
                                purgeVariantBusy
                              }
                              data-testid={`purge-deleted-variant-${dv.locale}`}
                              className="border-destructive-border/60 text-destructive-surface-foreground hover:bg-destructive-surface"
                              onClick={() => {
                                setPurgeVariantError(null);
                                setPurgeDeletedVariantTarget(dv);
                              }}
                            >
                              彻底删除
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
