import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  DialogBody,
  DialogFooter,
  Input,
  RadioGroup,
  RadioGroupItem,
} from "@docfabric/ui";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  type KdocPreviewHostRef,
  type SnippetSchemaCompatibility,
} from "@docfabric/kdoc-editor/core";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import type { AssetService } from "../../services/assetService.ts";
import type {
  SnippetBody,
  SnippetService,
} from "../../services/snippetService.ts";
import { createPreviewHost } from "../../editor/previewHost.ts";
import { AsyncState, ModalDialog, StatusBadge } from "../patterns/index.ts";
import { shortIdentifierHint } from "../patterns/patternHelpers.ts";
import { SnippetBodyPreview } from "./SnippetBodyPreview.tsx";
import {
  canInsertAsLinkedRef,
  filterSnippetPickerCandidates,
  formatDegradedKinds,
  loadSnippetPickerCandidateBody,
  loadSnippetPickerCandidates,
  resolveInsertModeForCandidate,
  type SnippetPickerCandidate,
  type SnippetPickerInsertMeta,
  type SnippetPickerInsertMode,
  type SnippetPickerStatusFilter,
} from "./snippetPickerModel.ts";

export interface SnippetPickerModalProps {
  projectId: string;
  locale: string;
  snippetService: SnippetService;
  assetService: AssetService;
  /** Document / Snippet 为 true；FAQ 为 false（禁止写入 snippetRef）。 */
  allowLinkedRef: boolean;
  /** Snippet 编辑器排除当前自身 snippetId，防止直接自循环。 */
  excludeSnippetId?: string;
  /** 受限宿主（如 FAQ）用于预览阶段检测降级块并给出预警。 */
  schemaCompatibilityCheck?: (
    body: KDocDocument | unknown,
  ) => SnippetSchemaCompatibility;
  onInsertCopy: (body: SnippetBody, meta: SnippetPickerInsertMeta) => void;
  onInsertRef?: (
    snippetId: string,
    revision: number,
    meta: SnippetPickerInsertMeta,
  ) => void;
  onClose: () => void;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
}

const STATUS_FILTER_OPTIONS: {
  value: SnippetPickerStatusFilter;
  label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "approved", label: "已有批准修订" },
  { value: "draft", label: "仅草稿" },
];

export const SnippetPickerModal: React.FC<SnippetPickerModalProps> = ({
  projectId,
  locale,
  snippetService,
  assetService,
  allowLinkedRef,
  excludeSnippetId,
  schemaCompatibilityCheck,
  onInsertCopy,
  onInsertRef,
  onClose,
  fallbackFocusRef,
}) => {
  const [candidates, setCandidates] = useState<SnippetPickerCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>("");
  const [reloadTick, setReloadTick] = useState(0);

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusFilter, setStatusFilter] =
    useState<SnippetPickerStatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("");
  const [requestedMode, setRequestedMode] =
    useState<SnippetPickerInsertMode>("copy");

  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const { imageDisplay, attachmentDisplay } = useMemo(
    () => ({
      imageDisplay: createImageDisplayRef(assetService),
      attachmentDisplay: createAttachmentDisplayRef(assetService),
    }),
    [assetService],
  );
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  previewHost.current = useMemo(
    () =>
      createPreviewHost({
        locale,
        projectId,
        assetService,
        snippetService,
      }),
    [locale, projectId, assetService, snippetService],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    void loadSnippetPickerCandidates({
      projectId,
      locale,
      snippetService,
      excludeSnippetId,
      search: appliedSearch,
      signal: controller.signal,
    })
      .then((items) => {
        if (controller.signal.aborted) return;
        setCandidates(items);
        const firstSelectable = items.find((item) => item.selectable);
        setSelectedId((prev) => {
          if (
            prev &&
            items.some(
              (item) => item.snippet.snippetId === prev && item.selectable,
            )
          ) {
            return prev;
          }
          return firstSelectable?.snippet.snippetId ?? "";
        });
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setCandidates([]);
        setLoadError(
          err instanceof Error && err.message
            ? err.message
            : "无法读取复用内容列表，请检查网络或权限后重试。",
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [
    projectId,
    locale,
    snippetService,
    excludeSnippetId,
    reloadTick,
    appliedSearch,
  ]);

  // P2-T098：候选数据返回后才渲染搜索框（加载态只有 AsyncState），因此自动
  // 聚焦必须跟随 `loading` 结束，而不是只在挂载时执行一次；否则焦点会停留在
  // 底部模式单选上，与 Spec §4.1「打开弹窗自动聚焦搜索框」不符。
  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const filteredCandidates = useMemo(
    () =>
      filterSnippetPickerCandidates(candidates, {
        search,
        status: statusFilter,
      }),
    [candidates, search, statusFilter],
  );

  useEffect(() => {
    if (
      selectedId &&
      filteredCandidates.some(
        (item) => item.snippet.snippetId === selectedId && item.selectable,
      )
    ) {
      return;
    }
    const next = filteredCandidates.find((item) => item.selectable);
    setSelectedId(next?.snippet.snippetId ?? "");
  }, [filteredCandidates, selectedId]);

  const selectedCandidate = useMemo(
    () =>
      filteredCandidates.find(
        (item) => item.snippet.snippetId === selectedId && item.selectable,
      ) ?? null,
    [filteredCandidates, selectedId],
  );

  // P8-T017: the lightweight list omits bodies; resolve the selected candidate
  // once (bounded revision read) instead of reading every candidate upfront.
  const [bodyLoading, setBodyLoading] = useState(false);
  useEffect(() => {
    if (!selectedCandidate || selectedCandidate.copyBody) {
      setBodyLoading(false);
      return;
    }
    const controller = new AbortController();
    setBodyLoading(true);
    void loadSnippetPickerCandidateBody(
      selectedCandidate,
      snippetService,
      controller.signal,
    )
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setCandidates((prev) =>
          prev.map((item) =>
            item.snippet.snippetId === loaded.snippet.snippetId ? loaded : item,
          ),
        );
        setBodyLoading(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBodyLoading(false);
      });
    return () => controller.abort();
  }, [selectedCandidate, snippetService]);

  const canLinkRef = canInsertAsLinkedRef(selectedCandidate, allowLinkedRef);
  const effectiveMode = resolveInsertModeForCandidate(
    selectedCandidate,
    requestedMode,
    allowLinkedRef,
  );

  useEffect(() => {
    if (!canLinkRef && requestedMode === "ref") {
      setRequestedMode("copy");
    }
  }, [canLinkRef, requestedMode]);

  const compatibility = useMemo(() => {
    if (!schemaCompatibilityCheck || !selectedCandidate?.copyBody) return null;
    return schemaCompatibilityCheck(selectedCandidate.copyBody);
  }, [schemaCompatibilityCheck, selectedCandidate]);

  const canConfirm = Boolean(
    selectedCandidate &&
    selectedCandidate.selectable &&
    selectedCandidate.copyBody &&
    selectedCandidate.copySource &&
    (effectiveMode === "ref"
      ? selectedCandidate.approvedRevision !== null &&
        typeof onInsertRef === "function"
      : !compatibility || compatibility.valid),
  );

  const handleConfirm = useCallback(() => {
    if (
      !selectedCandidate ||
      !selectedCandidate.copyBody ||
      !selectedCandidate.copySource
    ) {
      return;
    }
    if (effectiveMode === "ref") {
      if (selectedCandidate.approvedRevision === null || !onInsertRef) return;
      onInsertRef(
        selectedCandidate.snippet.snippetId,
        selectedCandidate.approvedRevision,
        {
          snippetId: selectedCandidate.snippet.snippetId,
          snippetName: selectedCandidate.snippet.name,
          locale,
          sourceKind: "approved",
          revision: selectedCandidate.approvedRevision,
          degradedKinds: [],
        },
      );
      onClose();
      return;
    }

    if (compatibility && !compatibility.valid) return;
    onInsertCopy(selectedCandidate.copyBody, {
      snippetId: selectedCandidate.snippet.snippetId,
      snippetName: selectedCandidate.snippet.name,
      locale,
      sourceKind: selectedCandidate.copySource,
      revision: selectedCandidate.approvedRevision,
      degradedKinds: compatibility?.degradedKinds ?? [],
    });
    onClose();
  }, [
    selectedCandidate,
    effectiveMode,
    onInsertRef,
    onInsertCopy,
    onClose,
    locale,
    compatibility,
  ]);

  const selectableFiltered = useMemo(
    () => filteredCandidates.filter((item) => item.selectable),
    [filteredCandidates],
  );

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (selectableFiltered.length === 0) return;
      event.preventDefault();
      const idx = selectableFiltered.findIndex(
        (item) => item.snippet.snippetId === selectedId,
      );
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex =
        idx === -1
          ? 0
          : (idx + delta + selectableFiltered.length) %
            selectableFiltered.length;
      const target = selectableFiltered[nextIndex];
      if (target) {
        setSelectedId(target.snippet.snippetId);
        itemRefs.current.get(target.snippet.snippetId)?.focus();
      }
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing && canConfirm) {
      event.preventDefault();
      handleConfirm();
    }
  };

  const titleNode = (
    <span className="flex flex-wrap items-center gap-2">
      <span>插入复用内容</span>
      <Badge variant="outline" className="font-mono text-[11px]">
        {locale}
      </Badge>
    </span>
  );

  return (
    <ModalDialog
      label="插入复用内容"
      title={titleNode}
      layout="panel"
      size="4xl"
      flushBody
      onClose={onClose}
      fallbackFocusRef={fallbackFocusRef}
    >
      <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden p-4 md:overflow-hidden">
        {loading ? (
          <div className="py-10">
            <AsyncState
              state="loading"
              variant="compact"
              title="正在加载复用内容…"
              description={`正在按当前语言 ${locale} 检索可用片段与批准修订。`}
            />
          </div>
        ) : loadError ? (
          <div className="py-8">
            <AsyncState
              variant="compact"
              error={{ message: loadError, err: null }}
              title="复用内容加载失败"
              primaryAction={{
                label: "重试",
                onClick: () => setReloadTick((t) => t + 1),
              }}
            />
          </div>
        ) : candidates.length === 0 ? (
          <div className="py-8" data-testid="snippet-picker-empty">
            <AsyncState
              state="empty"
              variant="compact"
              title="项目中暂无可用的复用内容"
              description="已归档片段与当前正在编辑的片段已自动排除。可前往「复用内容」新建或启用片段后再插入。"
            />
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 md:grid-cols-[minmax(0,300px)_1fr]">
            {/* 左侧列表栏：搜索、状态筛选与候选列表 */}
            <div className="flex min-h-0 min-w-0 flex-col gap-2.5 md:border-r md:border-border md:pr-4">
              <div className="relative">
                <Input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  maxLength={120}
                  aria-label="搜索复用内容"
                  placeholder="按片段标题或 ID 搜索…"
                  data-testid="snippet-picker-search"
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "ArrowDown" &&
                      selectableFiltered.length > 0
                    ) {
                      event.preventDefault();
                      const first = selectableFiltered[0];
                      setSelectedId(first.snippet.snippetId);
                      itemRefs.current.get(first.snippet.snippetId)?.focus();
                    } else if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      canConfirm
                    ) {
                      event.preventDefault();
                      handleConfirm();
                    }
                  }}
                />
              </div>

              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="状态筛选"
              >
                {STATUS_FILTER_OPTIONS.map((opt) => (
                  <Button
                    key={opt.value}
                    type="button"
                    size="xs"
                    variant={
                      statusFilter === opt.value ? "secondary" : "outline"
                    }
                    data-testid={`snippet-picker-filter-${opt.value}`}
                    onClick={() => setStatusFilter(opt.value)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>

              {filteredCandidates.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground space-y-2">
                  <p>没有匹配当前条件的复用内容。</p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                    }}
                  >
                    重置筛选
                  </Button>
                </div>
              ) : (
                <div
                  role="listbox"
                  aria-label="候选复用内容列表"
                  onKeyDown={handleListKeyDown}
                  className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 max-h-60 md:max-h-none"
                >
                  {filteredCandidates.map((item) => {
                    const isSelected =
                      item.selectable && item.snippet.snippetId === selectedId;
                    return (
                      <Button
                        key={item.snippet.snippetId}
                        ref={(el) => {
                          if (el) {
                            itemRefs.current.set(item.snippet.snippetId, el);
                          } else {
                            itemRefs.current.delete(item.snippet.snippetId);
                          }
                        }}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={!item.selectable}
                        variant={isSelected ? "secondary" : "ghost"}
                        data-testid={`snippet-picker-item-${item.snippet.snippetId}`}
                        onClick={() => {
                          if (item.selectable) {
                            setSelectedId(item.snippet.snippetId);
                          }
                        }}
                        className={`h-auto w-full min-w-0 flex-col items-start justify-start gap-1 whitespace-normal break-words rounded-lg border px-3 py-2 text-left ${
                          isSelected
                            ? "border-primary bg-accent/60"
                            : item.selectable
                              ? "border-border hover:bg-muted/60"
                              : "border-border/60 bg-muted/30 opacity-65"
                        }`}
                      >
                        <div className="flex w-full min-w-0 items-start justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                            {item.snippet.name}
                          </span>
                          {item.availability === "approved" &&
                          item.approvedRevision !== null ? (
                            <StatusBadge
                              tone="success"
                              className="shrink-0 text-[10px]"
                              dot
                            >
                              已批准 #{item.approvedRevision}
                            </StatusBadge>
                          ) : item.availability === "draft" ? (
                            <StatusBadge
                              tone="warning"
                              className="shrink-0 text-[10px]"
                              dot
                            >
                              草稿（未批准）
                            </StatusBadge>
                          ) : (
                            <StatusBadge
                              tone="neutral"
                              className="shrink-0 text-[10px]"
                            >
                              当前语言暂无内容
                            </StatusBadge>
                          )}
                        </div>
                        <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span className="font-mono">
                            {shortIdentifierHint(item.snippet.snippetId)}
                          </span>
                          {item.contentKinds.length > 0 && (
                            <span className="truncate">
                              · {item.contentKinds.slice(0, 3).join(" / ")}
                            </span>
                          )}
                        </div>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 右侧预览栏 */}
            <div className="flex min-h-0 min-w-0 flex-col gap-2.5 overflow-hidden">
              {selectedCandidate && selectedCandidate.copyBody ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                    <div className="min-w-0">
                      <h3
                        className="truncate text-sm font-semibold text-foreground"
                        data-testid="snippet-picker-preview-title"
                      >
                        {selectedCandidate.snippet.name}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {selectedCandidate.copySource === "approved" &&
                        selectedCandidate.approvedRevision !== null
                          ? `来源：已批准修订 #${selectedCandidate.approvedRevision}`
                          : "来源：当前草稿（未批准）"}
                        {selectedCandidate.contentKinds.length > 0
                          ? ` · 包含：${selectedCandidate.contentKinds.join("、")}`
                          : ""}
                      </p>
                    </div>
                  </div>

                  {compatibility && !compatibility.valid && (
                    <Alert
                      variant="destructive"
                      role="alert"
                      data-testid="snippet-picker-incompatible-alert"
                    >
                      <ConsoleIcon name="warning" size={16} />
                      <AlertDescription className="text-xs">
                        {compatibility.error ??
                          "当前片段内容在目标编辑器中无法展开插入。"}
                      </AlertDescription>
                    </Alert>
                  )}

                  {compatibility &&
                    compatibility.valid &&
                    compatibility.degradedKinds.length > 0 && (
                      <Alert
                        variant="warning"
                        role="status"
                        data-testid="snippet-picker-degraded-alert"
                      >
                        <ConsoleIcon name="warning" size={16} />
                        <AlertDescription className="text-xs">
                          该片段包含 FAQ 不支持的块类型（
                          {formatDegradedKinds(compatibility.degradedKinds)}
                          ），插入时将自动安全展开或转换为可读段落。
                        </AlertDescription>
                      </Alert>
                    )}

                  <div
                    className="min-h-[180px] flex-1 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3"
                    data-testid="snippet-picker-preview-body"
                  >
                    <SnippetBodyPreview
                      body={selectedCandidate.copyBody}
                      ariaLabel={`${selectedCandidate.snippet.name} 正文预览`}
                      imageDisplay={imageDisplay}
                      attachmentDisplay={attachmentDisplay}
                      previewHost={previewHost}
                    />
                  </div>
                </>
              ) : (
                <div className="flex min-h-[200px] flex-1 items-center justify-center rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  {bodyLoading && selectedCandidate
                    ? "正在按需加载该片段的精确语言正文…"
                    : `请在左侧选择一个在 ${locale} 下可用的复用内容片段进行预览。`}
                </div>
              )}
            </div>
          </div>
        )}
      </DialogBody>

      <DialogFooter className="flex flex-col gap-3 border-t border-border bg-muted/20 px-4 py-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1">
          {allowLinkedRef ? (
            <RadioGroup
              value={effectiveMode}
              onValueChange={(value) => {
                if (value === "ref" && !canLinkRef) return;
                setRequestedMode(value as SnippetPickerInsertMode);
              }}
              aria-label="插入模式"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              <label
                htmlFor="snippet-mode-copy"
                className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                  effectiveMode === "copy"
                    ? "border-primary bg-accent/50"
                    : "border-border bg-card"
                }`}
              >
                <RadioGroupItem
                  id="snippet-mode-copy"
                  value="copy"
                  className="mt-0.5 shrink-0"
                  data-testid="snippet-mode-copy"
                />
                <span className="min-w-0 space-y-0.5">
                  <span className="block font-medium text-foreground">
                    插入为可编辑内容
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    拷贝正文到当前文档，可自由修改
                  </span>
                </span>
              </label>

              <label
                htmlFor="snippet-mode-ref"
                className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                  !canLinkRef
                    ? "cursor-not-allowed border-border/60 bg-muted/40 opacity-65"
                    : effectiveMode === "ref"
                      ? "cursor-pointer border-primary bg-accent/50"
                      : "cursor-pointer border-border bg-card"
                }`}
              >
                <RadioGroupItem
                  id="snippet-mode-ref"
                  value="ref"
                  disabled={!canLinkRef}
                  className="mt-0.5 shrink-0"
                  data-testid="snippet-mode-ref"
                />
                <span className="min-w-0 space-y-0.5">
                  <span className="block font-medium text-foreground">
                    作为关联引用插入
                  </span>
                  <span
                    className="block text-[11px] text-muted-foreground"
                    data-testid="snippet-mode-ref-hint"
                  >
                    {canLinkRef && selectedCandidate?.approvedRevision !== null
                      ? `锁定已批准修订 #${selectedCandidate?.approvedRevision}，只读同步`
                      : "该片段在当前语言尚未有已批准修订，仅支持插入为可编辑内容"}
                  </span>
                </span>
              </label>
            </RadioGroup>
          ) : (
            <p
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="snippet-faq-copy-only-hint"
            >
              <ConsoleIcon name="info" size={14} className="shrink-0" />
              <span>FAQ 仅支持以可编辑副本插入（不建立关联引用）</span>
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            disabled={!canConfirm}
            data-testid="snippet-picker-confirm"
            onClick={handleConfirm}
          >
            {effectiveMode === "ref" ? "插入关联引用" : "插入可编辑内容"}
          </Button>
        </div>
      </DialogFooter>
    </ModalDialog>
  );
};
