import React, {
  useCallback,
  useEffect,
  useState,
  useMemo,
  useRef,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  DataTable,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
} from "../patterns/index.ts";
import {
  HttpTrashService,
  type SpaceTrashList,
  type TrashService,
  type TrashedDocumentItem,
  type TrashedDocumentVariantItem,
} from "../../services/trashService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  EmptyTrashDialog,
  PurgeConfirmDialog,
} from "../trash/TrashConfirmDialogs.tsx";
import {
  formatTrashDateTime,
  restoreDocumentFeedbackMessage,
  spaceTrashCount,
} from "../trash/trashFormatters.ts";

export interface SpaceTrashTabProps {
  spaceId: string;
  spaceName: string;
  canWrite: boolean;
  readOnlyHint?: string;
  trashService?: TrashService;
  onRestoredDocument?: (documentId: string, locale?: string) => void;
  onTrashChanged?: (nextCount: number) => void;
}

const getTrashedDocRowKey = (item: TrashedDocumentItem) => item.documentId;
const getTrashedVariantRowKey = (item: TrashedDocumentVariantItem) =>
  `${item.documentId}:${item.locale}`;

export const SpaceTrashTab: React.FC<SpaceTrashTabProps> = ({
  spaceId,
  spaceName,
  canWrite,
  readOnlyHint,
  trashService: injectedService,
  onRestoredDocument,
  onTrashChanged,
}) => {
  const service = useMemo(
    () =>
      injectedService ?? new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [injectedService],
  );
  const [subTab, setSubTab] = useState<"documents" | "variants">("documents");
  const [trash, setTrash] = useState<SpaceTrashList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyKeyRef = useRef(busyKey);
  busyKeyRef.current = busyKey;
  const loadTrashRef = useRef<() => Promise<void>>(async () => {});
  const onRestoredDocumentRef = useRef(onRestoredDocument);
  onRestoredDocumentRef.current = onRestoredDocument;

  const [purgeDocTarget, setPurgeDocTarget] =
    useState<TrashedDocumentItem | null>(null);
  const [purgeVariantTarget, setPurgeVariantTarget] =
    useState<TrashedDocumentVariantItem | null>(null);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);

  const [emptyOpen, setEmptyOpen] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [emptyError, setEmptyError] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await service.listSpaceTrash(spaceId);
      setTrash(list);
      onTrashChanged?.(spaceTrashCount(list));
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载空间回收站失败");
    } finally {
      setLoading(false);
    }
  }, [onTrashChanged, service, spaceId]);

  loadTrashRef.current = loadTrash;

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const totalCount = spaceTrashCount(trash);

  const handleRestoreDocument = useCallback(
    async (item: TrashedDocumentItem) => {
      if (busyKeyRef.current) return;
      setBusyKey(`restore-doc:${item.documentId}`);
      setActionError(null);
      try {
        const restored = await service.restoreDocument(
          item.documentId,
          item.etag,
        );
        const msg = restoreDocumentFeedbackMessage(restored.value, item);
        setFeedback(msg);
        toast.success(msg);
        notifyNavCountsChanged("documents");
        await loadTrashRef.current();
        onRestoredDocumentRef.current?.(
          restored.value.documentId,
          restored.value.variants[0]?.locale,
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "还原文档失败");
      } finally {
        setBusyKey(null);
      }
    },
    [service],
  );

  const handleRestoreVariant = useCallback(
    async (item: TrashedDocumentVariantItem) => {
      if (busyKeyRef.current) return;
      setBusyKey(`restore-var:${item.documentId}:${item.locale}`);
      setActionError(null);
      try {
        await service.restoreDocumentVariant(
          item.documentId,
          item.locale,
          item.etag,
        );
        const msg = `已恢复「${item.documentTitle}」的 ${item.locale} 语言变体（状态已回落为草稿，需重新提审批准）。`;
        setFeedback(msg);
        toast.success(msg);
        await loadTrashRef.current();
        onRestoredDocumentRef.current?.(item.documentId, item.locale);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "恢复语种失败");
      } finally {
        setBusyKey(null);
      }
    },
    [service],
  );

  const handlePurgeDocument = async () => {
    if (!purgeDocTarget || purging) return;
    setPurging(true);
    setPurgeError(null);
    try {
      await service.purgeDocument(
        purgeDocTarget.documentId,
        purgeDocTarget.etag,
      );
      const msg = `已彻底删除文档「${purgeDocTarget.title}」。`;
      setPurgeDocTarget(null);
      setFeedback(msg);
      toast.success(msg);
      await loadTrash();
    } catch (err) {
      setPurgeError(err instanceof Error ? err.message : "彻底删除文档失败");
    } finally {
      setPurging(false);
    }
  };

  const handlePurgeVariant = async () => {
    if (!purgeVariantTarget || purging) return;
    setPurging(true);
    setPurgeError(null);
    try {
      await service.purgeDocumentVariant(
        purgeVariantTarget.documentId,
        purgeVariantTarget.locale,
        purgeVariantTarget.etag,
      );
      const msg = `已彻底删除「${purgeVariantTarget.documentTitle}」的 ${purgeVariantTarget.locale} 语言变体。`;
      setPurgeVariantTarget(null);
      setFeedback(msg);
      toast.success(msg);
      await loadTrash();
    } catch (err) {
      setPurgeError(err instanceof Error ? err.message : "彻底删除语种失败");
    } finally {
      setPurging(false);
    }
  };

  const handleEmptyTrash = async () => {
    if (emptying) return;
    setEmptying(true);
    setEmptyError(null);
    try {
      const res = await service.emptySpaceTrash(spaceId);
      setEmptyOpen(false);
      const msg =
        res.skippedCount > 0
          ? `已彻底删除 ${res.purgedDocuments} 篇文档与 ${res.purgedVariants} 个语言变体，跳过 ${res.skippedCount} 项无权操作的条目。`
          : `已清空回收站（共彻底删除 ${res.purgedDocuments} 篇文档与 ${res.purgedVariants} 个语言变体）。`;
      setFeedback(msg);
      toast.success(msg);
      await loadTrash();
    } catch (err) {
      setEmptyError(err instanceof Error ? err.message : "清空回收站失败");
    } finally {
      setEmptying(false);
    }
  };

  const documentColumns: DataTableColumn<TrashedDocumentItem>[] = useMemo<
    DataTableColumn<TrashedDocumentItem>[]
  >(
    () => [
      {
        id: "title",
        header: "文档标题",
        cell: (item) => (
          <div className="min-w-44 max-w-80 space-y-0.5">
            <div className="font-medium text-foreground [overflow-wrap:anywhere]">
              {item.title}
            </div>
            {item.slug && (
              <div className="font-mono text-[11px] text-muted-foreground">
                /{item.slug}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "origin",
        header: "原位置说明",
        cell: (item) => (
          <span className="text-xs text-muted-foreground">
            {item.deletedFromParentNodeId
              ? `原父节点 ${item.deletedFromParentNodeId}`
              : "空间根目录"}
          </span>
        ),
      },
      {
        id: "locales",
        header: "语言",
        cell: (item) => (
          <span className="text-xs text-muted-foreground">
            {item.variantCount} 个（{item.locales.join(" / ")}）
          </span>
        ),
      },
      {
        id: "deletedBy",
        header: "删除人",
        cell: (item) => (
          <span className="text-xs text-foreground">
            {item.deletedByName || item.deletedBy}
          </span>
        ),
      },
      {
        id: "deletedAt",
        header: "删除时间",
        cell: (item) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {formatTrashDateTime(item.deletedAt)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (item) => {
          const editable = canWrite && item.authorization.role !== "viewer";
          const busy = busyKey === `restore-doc:${item.documentId}`;
          return (
            <TableRowActions
              inlineActions={
                editable
                  ? [
                      {
                        id: "restore",
                        label: "还原",
                        loading: busy,
                        loadingText: "还原中…",
                        disabled: Boolean(busyKey),
                        dataTestId: `restore-doc-${item.documentId}`,
                        onClick: () => void handleRestoreDocument(item),
                      },
                      {
                        id: "purge",
                        label: "彻底删除",
                        tone: "destructive",
                        disabled: Boolean(busyKey),
                        dataTestId: `purge-doc-${item.documentId}`,
                        onClick: () => {
                          setPurgeError(null);
                          setPurgeDocTarget(item);
                        },
                      },
                    ]
                  : []
              }
            />
          );
        },
      },
    ],
    [busyKey, canWrite, handleRestoreDocument],
  );

  const variantColumns: DataTableColumn<TrashedDocumentVariantItem>[] = useMemo<
    DataTableColumn<TrashedDocumentVariantItem>[]
  >(
    () => [
      {
        id: "document",
        header: "所属文档",
        cell: (item) => (
          <div className="min-w-44 max-w-80 space-y-0.5">
            <div className="font-medium text-foreground [overflow-wrap:anywhere]">
              {item.documentTitle}
            </div>
            <div className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
              原语种标题：{item.title}
            </div>
          </div>
        ),
      },
      {
        id: "locale",
        header: "语种",
        cell: (item) => <StatusBadge tone="neutral">{item.locale}</StatusBadge>,
      },
      {
        id: "deletedBy",
        header: "删除人",
        cell: (item) => (
          <span className="text-xs text-foreground">
            {item.deletedByName || item.deletedBy}
          </span>
        ),
      },
      {
        id: "deletedAt",
        header: "删除时间",
        cell: (item) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {formatTrashDateTime(item.deletedAt)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (item) => {
          const busy =
            busyKey === `restore-var:${item.documentId}:${item.locale}`;
          return (
            <TableRowActions
              inlineActions={
                canWrite
                  ? [
                      {
                        id: "restore-variant",
                        label: "恢复语种",
                        loading: busy,
                        loadingText: "恢复中…",
                        disabled: Boolean(busyKey),
                        dataTestId: `restore-variant-${item.documentId}-${item.locale}`,
                        onClick: () => void handleRestoreVariant(item),
                      },
                      {
                        id: "purge-variant",
                        label: "彻底删除",
                        tone: "destructive",
                        disabled: Boolean(busyKey),
                        dataTestId: `purge-variant-${item.documentId}-${item.locale}`,
                        onClick: () => {
                          setPurgeError(null);
                          setPurgeVariantTarget(item);
                        },
                      },
                    ]
                  : []
              }
            />
          );
        },
      },
    ],
    [busyKey, canWrite, handleRestoreVariant],
  );

  return (
    <div className="space-y-4" data-testid="space-trash-tab">
      <Section
        title={`${spaceName} · 回收站`}
        description="移入回收站的文档与语种不影响线上已激活站点及历史版本回滚；可在此还原，或执行不可逆的彻底删除。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadTrash()}
              disabled={loading}
            >
              <ConsoleIcon name="refresh" size={14} />
              刷新
            </Button>
            {canWrite && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={loading || totalCount === 0}
                data-testid="empty-space-trash-btn"
                onClick={() => {
                  setEmptyError(null);
                  setEmptyOpen(true);
                }}
              >
                <ConsoleIcon name="delete" size={14} />
                清空回收站
              </Button>
            )}
          </div>
        }
      >
        {!canWrite && readOnlyHint && (
          <Alert variant="warning" className="mb-3">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="text-xs">
              {readOnlyHint}
            </AlertDescription>
          </Alert>
        )}
        {feedback && (
          <Alert role="status" className="mb-3 bg-accent/40">
            <ConsoleIcon name="check_circle" size={16} />
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{feedback}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭提示"
                onClick={() => setFeedback(null)}
              >
                <ConsoleIcon name="close" size={12} />
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {actionError && (
          <Alert variant="destructive" role="alert" className="mb-3">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">
              {actionError}
            </AlertDescription>
          </Alert>
        )}

        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载空间回收站…"
          />
        ) : error ? (
          <AsyncState
            state="error"
            variant="compact"
            error={{ message: error, err: null }}
            title="加载空间回收站失败"
            primaryAction={{ label: "重试", onClick: () => void loadTrash() }}
          />
        ) : (
          <Tabs
            value={subTab}
            onValueChange={(value) =>
              setSubTab(value as "documents" | "variants")
            }
          >
            <TabsList className="mb-3">
              <TabsTrigger value="documents" data-testid="trash-tab-documents">
                已删除文档（{trash?.documents.length ?? 0}）
              </TabsTrigger>
              <TabsTrigger value="variants" data-testid="trash-tab-variants">
                已删除语种（{trash?.variants.length ?? 0}）
              </TabsTrigger>
            </TabsList>

            <TabsContent value="documents">
              <DataTable
                columns={documentColumns}
                rows={trash?.documents ?? []}
                getRowKey={getTrashedDocRowKey}
                ariaLabel="已删除文档表格"
                minWidthClassName="min-w-[760px]"
                emptyTitle="回收站暂无已删除文档"
                emptyDescription="删除的文档将暂时保留在这里，可随时还原回目录树。"
              />
            </TabsContent>

            <TabsContent value="variants">
              <DataTable
                columns={variantColumns}
                rows={trash?.variants ?? []}
                getRowKey={getTrashedVariantRowKey}
                ariaLabel="已删除语种表格"
                minWidthClassName="min-w-[700px]"
                emptyTitle="暂无已删除语种"
                emptyDescription="活跃文档中单独删除的语言变体会显示在这里，支持恢复为草稿或彻底清除。"
              />
            </TabsContent>
          </Tabs>
        )}
      </Section>

      <PurgeConfirmDialog
        open={purgeDocTarget !== null}
        itemName={purgeDocTarget?.title ?? ""}
        itemTypeLabel="文档"
        busy={purging}
        error={purgeError}
        onConfirm={handlePurgeDocument}
        onCancel={() => {
          if (!purging) setPurgeDocTarget(null);
        }}
      />

      <PurgeConfirmDialog
        open={purgeVariantTarget !== null}
        itemName={
          purgeVariantTarget
            ? `${purgeVariantTarget.documentTitle} (${purgeVariantTarget.locale})`
            : ""
        }
        itemTypeLabel="语言变体"
        busy={purging}
        error={purgeError}
        onConfirm={handlePurgeVariant}
        onCancel={() => {
          if (!purging) setPurgeVariantTarget(null);
        }}
      />

      <EmptyTrashDialog
        open={emptyOpen}
        title={`清空「${spaceName}」回收站`}
        summaryText={`${trash?.documents.length ?? 0} 篇文档与 ${trash?.variants.length ?? 0} 个语言变体`}
        busy={emptying}
        error={emptyError}
        onConfirm={handleEmptyTrash}
        onClose={() => setEmptyOpen(false)}
      />
    </div>
  );
};
