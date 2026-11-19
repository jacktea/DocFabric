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
  extractBodyBlockIds,
  extractBodyHeadings,
  headingsEqual,
  readApprovedReference,
  readReferenceDraft,
  readReferenceSections,
  readReferenceTarget,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
  type CurrentDocumentContext,
  type ReferenceHeading,
  type ReferenceSections,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";

const editorialLabel = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

function headingsForSource(
  sections: ReferenceSections | null,
  source: ReferenceSectionSource | null,
): ReferenceHeading[] {
  if (!sections || !source) return [];
  if (source === "live") return sections.liveHeadings ?? [];
  if (source === "approved") return sections.approvedHeadings;
  return sections.draftHeadings;
}

export function DocumentReferencePicker({
  service,
  projectId,
  locale,
  source,
  sourceSpaceName,
  currentDocument,
  replacing,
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
  onClose: () => void;
  onPick: (documentId: string, blockId?: string) => void;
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
        const nextHeadings = headingsForSource(loaded, loaded.defaultSource);
        setChoice((id) =>
          nextHeadings.some((heading) => heading.id === id) ? id : "",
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
    const nextHeadings = headingsForSource(sections, nextSource);
    setChoice((id) =>
      nextHeadings.some((heading) => heading.id === id) ? id : "",
    );
  };
  const commit = async () => {
    if (!target || confirming) return;
    const blockId = choice || undefined;
    const { signal } = (confirmation.current = new AbortController());
    setConfirming(true);
    try {
      const fresh = await readReferenceTarget(
        service,
        projectId,
        target.documentId,
        signal,
      );
      if (blockId) {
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
          const draft = await readReferenceDraft(
            service,
            fresh,
            locale,
            signal,
          );
          if (!draft || !extractBodyBlockIds(draft.body).has(blockId)) {
            if (signal.aborted) return;
            setChoice("");
            setSections(null);
            retryTarget();
            return;
          }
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

  const liveHeadings =
    currentDocument && currentDocument.locale === locale
      ? extractBodyHeadings(currentDocument.body)
      : [];
  const headings = headingsForSource(sections, activeSource);
  const approvedHeadingIds = new Set(
    (sections?.approvedHeadings ?? []).map((heading) => heading.id),
  );
  const draftOrLiveSource: ReferenceSectionSource | null =
    sections?.liveHeadings !== null && sections?.liveHeadings !== undefined
      ? "live"
      : sections?.draft
        ? "draft"
        : null;
  const draftOrLiveHeadings =
    draftOrLiveSource === "live"
      ? (sections?.liveHeadings ?? [])
      : (sections?.draftHeadings ?? []);
  const canSwitchSource = Boolean(
    sections?.approved &&
    draftOrLiveSource &&
    !headingsEqual(draftOrLiveHeadings, sections.approvedHeadings),
  );
  const targetVariant =
    target && (referenceVariant(target, locale) ?? target.variants[0]);
  const dialogTitle = replacing ? "更换文档引用" : "插入文档引用";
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
          {selectedId && (
            <Button
              type="button"
              disabled={confirming}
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
            liveHeadings.length > 0 &&
            currentDocument && (
              <div
                className="rounded-md border border-border bg-muted/30 p-2 space-y-1.5"
                data-testid="current-document-headings"
              >
                <div className="text-xs font-medium text-muted-foreground">
                  本页章节（当前实时草稿 · 点击直接插入）
                </div>
                <ul className="max-h-36 overflow-y-auto space-y-0.5">
                  {liveHeadings.map((heading) => (
                    <li key={heading.id}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto w-full justify-start break-words rounded px-2 py-1 text-left text-xs font-normal hover:bg-secondary"
                        style={{
                          paddingInlineStart: 8 + (heading.level - 1) * 12,
                        }}
                        onClick={() =>
                          onPick(currentDocument.documentId, heading.id)
                        }
                      >
                        <span className="min-w-0 truncate">
                          {heading.title}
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
              <fieldset className="space-y-3 text-sm" disabled={confirming}>
                <legend className="mb-2 text-xs">引用范围</legend>
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="reference-scope"
                    checked={!choice}
                    onChange={() => setChoice("")}
                  />
                  整篇文档
                </label>
                {sectionState === "loading" ? (
                  <p role="status">正在读取 {locale} 章节…</p>
                ) : sectionState === "error" ? (
                  <div role="alert" className="space-y-2">
                    <p>无法读取目标章节。</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={retryTarget}
                    >
                      重试章节读取
                    </Button>
                  </div>
                ) : !sections || !sections.hasVariant ? (
                  <p>{locale} 尚无该语言变体，可以引用整篇文档。</p>
                ) : sections.variantArchived && activeSource !== "live" ? (
                  <p>{locale} 变体已归档，可以引用整篇文档。</p>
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
                        <p>可直接引用本页刚编写的章节，无需先走审批流程。</p>
                      </div>
                    ) : activeSource === "draft" ? (
                      <div className="space-y-0.5 text-xs text-muted-foreground">
                        <p>{locale} · 最新草稿</p>
                        <p>草稿章节可先建立引用，站点发布前需批准目标文档。</p>
                      </div>
                    ) : (
                      sections.approved && (
                        <p className="text-xs text-muted-foreground">
                          {locale} · 已批准修订 #{sections.approved.revision}
                        </p>
                      )
                    )}
                    {headings.length === 0 && (
                      <p>当前版本暂无标题章节，可以引用整篇文档。</p>
                    )}
                    {headings.map((heading) => {
                      const isDraftOnly =
                        activeSource !== "approved" &&
                        Boolean(sections.approved) &&
                        !approvedHeadingIds.has(heading.id);
                      return (
                        <label
                          key={heading.id}
                          className="flex items-start gap-2 break-words"
                          style={{
                            paddingInlineStart: (heading.level - 1) * 8,
                          }}
                        >
                          <input
                            type="radio"
                            name="reference-scope"
                            checked={choice === heading.id}
                            onChange={() => setChoice(heading.id)}
                          />
                          <span className="min-w-0 flex-1">
                            {heading.title}
                          </span>
                          {isDraftOnly && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              草稿
                            </span>
                          )}
                        </label>
                      );
                    })}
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
