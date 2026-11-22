import { useEffect, useRef, useState } from "react";
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { ModalDialog } from "../patterns/index.ts";
import { shortIdentifierHint } from "../patterns/patternHelpers.ts";
import {
  EditorError,
  HttpEditorService,
  type EditorService,
  type ReferenceDocument,
  type ReferenceDocumentPage,
  type ReferenceSpace,
} from "../../services/editorService.ts";
import {
  blocksEqual,
  extractBodyBlockIds,
  extractBodyBlocks,
  readApprovedReference,
  readReferenceDraft,
  readReferenceSections,
  readReferenceTarget,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
  type CurrentDocumentContext,
  type ReferenceBlock,
  type ReferenceSections,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";

const editorialLabel = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

function blocksForSource(
  sections: ReferenceSections | null,
  source: ReferenceSectionSource | null,
): ReferenceBlock[] {
  if (!sections || !source) return [];
  if (source === "live") return sections.liveBlocks ?? [];
  if (source === "approved") return sections.approvedBlocks;
  return sections.draftBlocks;
}

export function DocumentReferencePicker({
  service,
  projectId,
  locale,
  source,
  sourceSpaceName,
  currentDocument,
  replacing,
  allowWholeDocument = false,
  onClose,
  onPick,
}: {
  service: EditorService;
  projectId: string;
  locale: string;
  source?: ReferenceDocument;
  sourceSpaceName?: string;
  currentDocument?: CurrentDocumentContext;
  replacing: boolean;
  /** Inline document links may target the whole document (blockId null). */
  allowWholeDocument?: boolean;
  onClose: () => void;
  onPick: (documentId: string, blockId: string | null) => void;
}) {
  const [q, setQ] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState<ReferenceDocumentPage | null>(null);
  const [spaces, setSpaces] = useState<ReferenceSpace[]>([]);
  const [listError, setListError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [target, setTarget] = useState<ReferenceDocument | null>(null);
  const [sections, setSections] = useState<ReferenceSections | null>(null);
  const [activeSource, setActiveSource] =
    useState<ReferenceSectionSource | null>(null);
  const [sectionState, setSectionState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [targetError, setTargetError] = useState("");
  const [choice, setChoice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<AbortController | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    (selectedId ? back.current : search.current)?.focus();
  }, [selectedId]);

  useEffect(() => () => confirmation.current?.abort(), []);

  useEffect(() => {
    if (selectedId) return;
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      const { signal } = (request = new AbortController());
      setListError(false);
      if (!(service instanceof HttpEditorService)) {
        const match =
          source &&
          (!spaceId || spaceId === source.spaceId) &&
          [source.documentId, ...source.variants.map((v) => v.title)].some(
            (value) => value.toLowerCase().includes(q.trim().toLowerCase()),
          );
        setSpaces(
          source && sourceSpaceName
            ? [{ spaceId: source.spaceId, name: sourceSpaceName }]
            : [],
        );
        setPage({ items: match && source ? [source] : [], nextCursor: null });
        return;
      }
      void Promise.all([
        service.listReferenceDocuments(
          projectId,
          {
            q,
            spaceId,
            cursor: cursors.at(-1) ?? null,
          },
          signal,
        ),
        service.listReferenceSpaces(projectId, signal),
      ])
        .then(([result, options]) => {
          if (signal.aborted) return;
          setPage(result);
          setSpaces(options);
        })
        .catch(() => {
          if (signal.aborted) return;
          setPage(null);
          setSpaces([]);
          setListError(true);
        });
    };
    const revalidate = () => {
      setPage(null);
      setSpaces([]);
      if (document.hidden) request?.abort();
      else refresh();
    };
    const debounce = window.setTimeout(refresh, 200);
    const interval = window.setInterval(refresh, referenceRefreshMs);
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      request?.abort();
      clearTimeout(debounce);
      clearInterval(interval);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("offline", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [
    service,
    projectId,
    q,
    spaceId,
    cursors,
    attempt,
    selectedId,
    source,
    sourceSpaceName,
  ]);

  useEffect(() => {
    if (!selectedId) return;
    let request: AbortController | undefined;
    const refresh = async () => {
      request?.abort();
      const { signal } = (request = new AbortController());
      let document: ReferenceDocument;
      try {
        document = await readReferenceTarget(
          service,
          projectId,
          selectedId,
          signal,
        );
        if (signal.aborted) return;
        setTarget(document);
        setTargetError("");
      } catch (error) {
        if (signal.aborted) return;
        setTarget(null);
        setSections(null);
        setActiveSource(null);
        setChoice("");
        setTargetError(
          error instanceof EditorError && [401, 403, 404].includes(error.status)
            ? referenceUnavailable
            : "无法读取目标文档。",
        );
        return;
      }
      try {
        const loaded = await readReferenceSections(
          service,
          document,
          locale,
          signal,
          currentDocument,
        );
        if (signal.aborted) return;
        setSections(loaded);
        setActiveSource(loaded.defaultSource);
        setSectionState("ready");
        const nextBlocks = blocksForSource(loaded, loaded.defaultSource);
        setChoice((id) =>
          nextBlocks.some((block) => block.id === id) ? id : "",
        );
      } catch (error) {
        if (signal.aborted) return;
        setSections(null);
        setActiveSource(null);
        setChoice("");
        if (
          error instanceof EditorError &&
          [401, 403, 404].includes(error.status)
        ) {
          setTarget(null);
          setTargetError(referenceUnavailable);
        } else {
          setSectionState("error");
        }
      }
    };
    const revalidate = () => {
      setTarget(null);
      setSections(null);
      setActiveSource(null);
      if (document.hidden) request?.abort();
      else void refresh();
    };
    void refresh();
    const interval = window.setInterval(refresh, referenceRefreshMs);
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      request?.abort();
      clearInterval(interval);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("offline", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
    // currentDocument is snapshotted when opening or revalidating target sections.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service, projectId, locale, selectedId, attempt]);

  const firstPage = () => {
    setPage(null);
    setCursors([null]);
  };
  const retryTarget = () => {
    setTargetError("");
    setSectionState("loading");
    setAttempt((value) => value + 1);
  };
  const select = (id: string) => {
    confirmation.current?.abort();
    setConfirming(false);
    setTarget(null);
    setSections(null);
    setActiveSource(null);
    setChoice("");
    setTargetError("");
    setSectionState("loading");
    if (!id) firstPage();
    setSelectedId(id);
  };
  const switchSource = (nextSource: ReferenceSectionSource) => {
    setActiveSource(nextSource);
    const nextBlocks = blocksForSource(sections, nextSource);
    setChoice((id) => (nextBlocks.some((block) => block.id === id) ? id : ""));
  };
  const commit = async () => {
    if (!target || confirming || !choice) return;
    const blockId = choice;
    const { signal } = (confirmation.current = new AbortController());
    setConfirming(true);
    try {
      const fresh = await readReferenceTarget(
        service,
        projectId,
        target.documentId,
        signal,
      );
      if (
        activeSource === "live" &&
        currentDocument?.documentId === fresh.documentId &&
        currentDocument.locale === locale
      ) {
        if (!extractBodyBlockIds(currentDocument.body).has(blockId)) {
          if (signal.aborted) return;
          setChoice("");
          retryTarget();
          return;
        }
      } else if (activeSource === "approved") {
        const approved = await readApprovedReference(
          service,
          fresh,
          locale,
          signal,
        );
        if (
          !approved ||
          approved.revision !== sections?.approved?.revision ||
          !extractBodyBlockIds(approved.body).has(blockId)
        ) {
          if (signal.aborted) return;
          setChoice("");
          setSections(null);
          retryTarget();
          return;
        }
      } else {
        const draft = await readReferenceDraft(service, fresh, locale, signal);
        if (!draft || !extractBodyBlockIds(draft.body).has(blockId)) {
          if (signal.aborted) return;
          setChoice("");
          setSections(null);
          retryTarget();
          return;
        }
      }
      if (!signal.aborted) onPick(fresh.documentId, blockId);
    } catch (error) {
      if (signal.aborted) return;
      setTarget(null);
      setSections(null);
      setActiveSource(null);
      setChoice("");
      setTargetError(
        error instanceof EditorError && [401, 403, 404].includes(error.status)
          ? referenceUnavailable
          : "无法确认目标。请重试。",
      );
    } finally {
      if (!signal.aborted) setConfirming(false);
    }
  };
  // An inline link needs no anchor: point at the target document's top. Only
  // the target's current readability is revalidated, exactly like the block
  // path, but the block list stays irrelevant.
  const commitWholeDocument = async () => {
    if (!target || confirming || !allowWholeDocument) return;
    const { signal } = (confirmation.current = new AbortController());
    setConfirming(true);
    try {
      const fresh = await readReferenceTarget(
        service,
        projectId,
        target.documentId,
        signal,
      );
      if (!signal.aborted) onPick(fresh.documentId, null);
    } catch (error) {
      if (signal.aborted) return;
      setTarget(null);
      setSections(null);
      setActiveSource(null);
      setChoice("");
      setTargetError(
        error instanceof EditorError && [401, 403, 404].includes(error.status)
          ? referenceUnavailable
          : "无法确认目标。请重试。",
      );
    } finally {
      if (!signal.aborted) setConfirming(false);
    }
  };

  const liveBlocks =
    currentDocument && currentDocument.locale === locale
      ? extractBodyBlocks(currentDocument.body)
      : [];
  const blocks = blocksForSource(sections, activeSource);
  const approvedBlockIds = new Set(
    (sections?.approvedBlocks ?? []).map((block) => block.id),
  );
  const draftOrLiveSource: ReferenceSectionSource | null =
    sections?.liveBlocks !== null && sections?.liveBlocks !== undefined
      ? "live"
      : sections?.draft
        ? "draft"
        : null;
  const draftOrLiveBlocks =
    draftOrLiveSource === "live"
      ? (sections?.liveBlocks ?? [])
      : (sections?.draftBlocks ?? []);
  const canSwitchSource = Boolean(
    sections?.approved &&
    draftOrLiveSource &&
    !blocksEqual(draftOrLiveBlocks, sections.approvedBlocks),
  );
  const targetVariant =
    target && (referenceVariant(target, locale) ?? target.variants[0]);
  const dialogTitle = allowWholeDocument
    ? replacing
      ? "更换文档链接"
      : "插入文档链接"
    : replacing
      ? "更换文档引用"
      : "插入文档引用";
  return (
    <ModalDialog
      label={dialogTitle}
      title={dialogTitle}
      layout="panel"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={confirming}
            onClick={onClose}
          >
            取消
          </Button>
          {selectedId && allowWholeDocument && (
            <Button
              type="button"
              variant="outline"
              disabled={confirming || !target}
              title="不指定段落，链接到目标文档顶部"
              onClick={() => void commitWholeDocument()}
            >
              {replacing ? "改为整篇文档链接" : "链接整篇文档"}
            </Button>
          )}
          {selectedId && (
            <Button
              type="button"
              disabled={confirming || !choice}
              title={!choice ? "请先选择一个引用块" : undefined}
              onClick={() => void commit()}
            >
              {confirming ? "正在确认…" : replacing ? "更换引用" : "插入引用"}
            </Button>
          )}
        </>
      }
    >
      {!selectedId ? (
        <>
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <label className="min-w-0 space-y-1 text-xs">
              <span>关键词</span>
              <Input
                ref={search}
                className="w-full min-w-0"
                type="search"
                maxLength={160}
                placeholder="搜索标题或文档 ID"
                value={q}
                onKeyDown={(event) => {
                  if (
                    event.key === "Escape" &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    onClose();
                  }
                }}
                onChange={(event) => {
                  setQ(event.target.value);
                  firstPage();
                }}
              />
            </label>
            <label className="min-w-0 space-y-1 text-xs">
              <span>知识空间</span>
              <Select
                value={spaceId}
                onValueChange={(value) => {
                  setSpaceId(value);
                  firstPage();
                }}
              >
                <SelectTrigger aria-label="知识空间" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">全部空间</SelectItem>
                  {spaces.map((space) => (
                    <SelectItem key={space.spaceId} value={space.spaceId}>
                      {space.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          {!q.trim() &&
            (!spaceId || spaceId === "__all") &&
            liveBlocks.length > 0 &&
            currentDocument && (
              <div
                className="min-w-0 rounded-md border border-border bg-muted/30 p-2 space-y-1.5"
                data-testid="current-document-blocks"
              >
                <div className="text-xs font-medium text-muted-foreground">
                  本页文本块（当前实时草稿 · 点击直接插入）
                </div>
                <ul className="max-h-48 overflow-y-auto space-y-0.5">
                  {liveBlocks.map((block) => (
                    <li key={block.id} className="min-w-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto w-full min-w-0 flex-col items-start justify-start gap-0.5 whitespace-normal break-words rounded px-2 py-1 text-left text-xs font-normal hover:bg-secondary"
                        onClick={() =>
                          onPick(currentDocument.documentId, block.id)
                        }
                      >
                        <span className="w-full min-w-0 truncate text-[11px] text-muted-foreground">
                          {block.label}
                        </span>
                        <span className="w-full min-w-0 truncate">
                          {block.preview}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          {listError ? (
            <div role="alert" className="space-y-2 text-sm">
              <p>无法读取文档列表或此页已失效。</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setListError(false);
                  setSpaceId("");
                  firstPage();
                }}
              >
                重试
              </Button>
            </div>
          ) : !page ? (
            <p role="status" className="text-sm">
              正在读取文档…
            </p>
          ) : page.items.length === 0 ? (
            <p role="status" className="text-sm">
              没有匹配的文档
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {page.items.map((item) => {
                const variant =
                  referenceVariant(item, locale) ?? item.variants[0];
                const space = spaces.find(
                  (candidate) => candidate.spaceId === item.spaceId,
                );
                const titleText = variant?.title ?? item.documentId;
                const hasDuplicate =
                  page.items.filter((candidate) => {
                    const candVariant =
                      referenceVariant(candidate, locale) ??
                      candidate.variants[0];
                    return (
                      (candVariant?.title ?? candidate.documentId) ===
                        titleText && candidate.spaceId === item.spaceId
                    );
                  }).length > 1;
                return (
                  <li key={item.documentId}>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto w-full flex-col items-start justify-start gap-0.5 whitespace-normal break-words rounded px-2 py-2 text-left hover:bg-secondary"
                      onClick={() => select(item.documentId)}
                    >
                      <span className="block text-sm font-medium">
                        {titleText}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {space?.name ?? item.spaceId} · {variant?.locale} ·{" "}
                        {variant && editorialLabel[variant.editorialState]}
                        {hasDuplicate
                          ? ` · ${shortIdentifierHint(item.documentId)}`
                          : ""}
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {page && (cursors.length > 1 || page.nextCursor) && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cursors.length < 2}
                onClick={() => {
                  setPage(null);
                  setCursors(cursors.slice(0, -1));
                }}
              >
                上一页
              </Button>
              <span>第 {cursors.length} 页</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!page.nextCursor}
                onClick={() => {
                  setPage(null);
                  setCursors([...cursors, page.nextCursor]);
                }}
              >
                下一页
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <Button
            type="button"
            ref={back}
            variant="outline"
            size="sm"
            onClick={() => select("")}
          >
            返回文档列表
          </Button>
          {targetError ? (
            <div role="alert" className="space-y-2 text-sm">
              <p>{targetError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={retryTarget}
              >
                重试
              </Button>
            </div>
          ) : !target ? (
            <p role="status" className="text-sm">
              正在读取目标文档…
            </p>
          ) : (
            <>
              <h3 className="break-words font-medium">
                {targetVariant?.title}
              </h3>
              {allowWholeDocument && (
                <p className="text-xs text-muted-foreground">
                  行内文档链接可以不指定段落：使用「链接整篇文档」直接跳到目标文档顶部。
                </p>
              )}
              <fieldset
                className="min-w-0 space-y-3 text-sm"
                disabled={confirming}
              >
                <legend className="mb-2 text-xs">引用块</legend>
                {sectionState === "loading" ? (
                  <p role="status">正在读取 {locale} 文本块…</p>
                ) : sectionState === "error" ? (
                  <div role="alert" className="space-y-2">
                    <p>无法读取目标文本块。</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={retryTarget}
                    >
                      重试文本块读取
                    </Button>
                  </div>
                ) : !sections || !sections.hasVariant ? (
                  <p>
                    {locale}{" "}
                    尚无该语言变体，无法选择引用块；请先创建并批准目标语言。
                  </p>
                ) : sections.variantArchived && activeSource !== "live" ? (
                  <p>{locale} 变体已归档，无法新建段落引用。</p>
                ) : (
                  <>
                    {canSwitchSource &&
                      draftOrLiveSource &&
                      sections.approved && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant={
                              activeSource === draftOrLiveSource
                                ? "secondary"
                                : "outline"
                            }
                            size="xs"
                            onClick={() => switchSource(draftOrLiveSource)}
                          >
                            {draftOrLiveSource === "live"
                              ? "当前实时草稿"
                              : "最新草稿"}
                          </Button>
                          <Button
                            type="button"
                            variant={
                              activeSource === "approved"
                                ? "secondary"
                                : "outline"
                            }
                            size="xs"
                            onClick={() => switchSource("approved")}
                          >
                            已批准修订 #{sections.approved.revision}
                          </Button>
                        </div>
                      )}
                    {activeSource === "live" ? (
                      <div className="space-y-0.5 text-xs text-muted-foreground">
                        <p>{locale} · 当前编辑草稿（实时）</p>
                        <p>可直接引用本页刚编写的文本块，无需先走审批流程。</p>
                      </div>
                    ) : activeSource === "draft" ? (
                      <div className="space-y-0.5 text-xs text-muted-foreground">
                        <p>{locale} · 最新草稿</p>
                        <p>
                          草稿块可先建立引用；目标文档批准前，站点发布时该摘录不可用。
                        </p>
                      </div>
                    ) : (
                      sections.approved && (
                        <p className="text-xs text-muted-foreground">
                          {locale} · 已批准修订 #{sections.approved.revision}
                        </p>
                      )
                    )}
                    {blocks.length === 0 && <p>当前版本没有可引用的文本块。</p>}
                    {blocks.length > 0 && (
                      <ul className="min-w-0 space-y-1">
                        {blocks.map((block) => {
                          const isDraftOnly =
                            activeSource !== "approved" &&
                            Boolean(sections.approved) &&
                            !approvedBlockIds.has(block.id);
                          return (
                            <li key={block.id} className="min-w-0">
                              <label className="flex min-w-0 items-start gap-2 break-words">
                                <input
                                  className="mt-1 shrink-0"
                                  type="radio"
                                  name="reference-scope"
                                  checked={choice === block.id}
                                  onChange={() => setChoice(block.id)}
                                />
                                <span className="min-w-0 flex-1 space-y-0.5">
                                  <span className="block text-[11px] text-muted-foreground">
                                    {block.label}
                                  </span>
                                  <span className="block min-w-0 break-words">
                                    {block.preview}
                                  </span>
                                </span>
                                {isDraftOnly && (
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    草稿
                                  </span>
                                )}
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </>
                )}
              </fieldset>
            </>
          )}
        </>
      )}
    </ModalDialog>
  );
}
