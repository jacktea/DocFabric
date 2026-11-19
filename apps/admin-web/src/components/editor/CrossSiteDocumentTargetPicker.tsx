import { useEffect, useRef, useState } from "react";
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import { ModalDialog } from "../patterns/index.ts";
import { shortIdentifierHint } from "../patterns/patternHelpers.ts";
import {
  EditorError,
  HttpEditorService,
  type CrossSiteDocumentTarget,
  type CrossSiteDocumentTargetPage,
  type EditorService,
  type ReferenceDocument,
} from "../../services/editorService.ts";
import {
  extractBodyBlockIds,
  headingsEqual,
  readApprovedReference,
  readReferenceDraft,
  readReferenceSections,
  readReferenceTarget,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
  type ReferenceHeading,
  type ReferenceSections,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";

export interface CrossSiteDocumentPick {
  siteId: string;
  documentId: string;
  blockId?: string;
  label: string;
}

function crossSiteHeadingsForSource(
  sections: ReferenceSections | null,
  source: ReferenceSectionSource | null,
): ReferenceHeading[] {
  if (!sections || !source) return [];
  if (source === "approved") return sections.approvedHeadings;
  return sections.draftHeadings;
}

/**
 * P3-T019 cross-site target picker. The list is one server-filtered page of
 * jointly readable (Site, Document) pairs; unreadable targets never appear,
 * with no placeholder or hidden count. An expired cursor (400) clears back to
 * the first page instead of mislabelling stale rows.
 */
export function CrossSiteDocumentTargetPicker({
  service,
  projectId,
  locale,
  replacing,
  initial,
  onClose,
  onPick,
}: {
  service: EditorService;
  projectId: string;
  locale: string;
  replacing: boolean;
  initial?: CrossSiteDocumentPick;
  onClose: () => void;
  onPick: (pick: CrossSiteDocumentPick) => void;
}) {
  const [q, setQ] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState<CrossSiteDocumentTargetPage | null>(null);
  const [listError, setListError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<CrossSiteDocumentTarget | null>(
    null,
  );
  const [target, setTarget] = useState<ReferenceDocument | null>(null);
  const [sections, setSections] = useState<ReferenceSections | null>(null);
  const [activeSource, setActiveSource] =
    useState<ReferenceSectionSource | null>(null);
  const [sectionState, setSectionState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [targetError, setTargetError] = useState("");
  const [choice, setChoice] = useState("");
  const [label, setLabel] = useState(initial?.label ?? "");
  const [labelTouched, setLabelTouched] = useState(Boolean(initial?.label));
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<AbortController | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);

  const detail = Boolean(selected) || Boolean(initial);

  useEffect(() => {
    if (selected || target) return;
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      const { signal } = (request = new AbortController());
      setListError("");
      if (!(service instanceof HttpEditorService)) {
        setPage({ items: [], nextCursor: null });
        return;
      }
      void service
        .listCrossSiteDocumentTargets(
          projectId,
          {
            locale,
            query: q,
            cursor: cursors.at(-1) ?? null,
            limit: 10,
          },
          signal,
        )
        .then((result) => {
          if (signal.aborted) return;
          setPage(result);
        })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          setPage(null);
          if (error instanceof EditorError && error.status === 400) {
            // An invalid/expired cursor is not a permission signal: clear the
            // page stack and reload the first page with a visible status.
            setCursors([null]);
            setListError("此页已失效，已回到第一页。");
            return;
          }
          if (error instanceof EditorError && error.status === 404) {
            setListError("无法读取目标站点列表。");
            return;
          }
          setListError("无法读取目标列表。");
        });
    };
    const revalidate = () => {
      setPage(null);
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
  }, [service, projectId, locale, q, cursors, attempt, selected, target]);

  const selectedTarget: CrossSiteDocumentPick | null = selected
    ? {
        siteId: selected.siteId,
        documentId: selected.documentId,
        label: selected.documentTitle,
      }
    : (initial ?? null);

  useEffect(() => {
    if (!detail || !selectedTarget) return;
    let request: AbortController | undefined;
    const refresh = async () => {
      request?.abort();
      const { signal } = (request = new AbortController());
      let document_: ReferenceDocument;
      try {
        document_ = await readReferenceTarget(
          service,
          projectId,
          selectedTarget.documentId,
          signal,
        );
        if (signal.aborted) return;
        setTarget(document_);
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
      if (!labelTouched) {
        const variant = referenceVariant(document_, locale);
        setLabel(variant?.title ?? document_.documentId);
      }
      try {
        const loaded = await readReferenceSections(
          service,
          document_,
          locale,
          signal,
        );
        if (signal.aborted) return;
        setSections(loaded);
        setActiveSource(loaded.defaultSource);
        setSectionState("ready");
        const nextHeadings = crossSiteHeadingsForSource(
          loaded,
          loaded.defaultSource,
        );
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
    // labelTouched only picks the initial default and must not re-run the read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service, projectId, locale, detail, selectedTarget?.documentId, attempt]);

  useEffect(() => {
    (selected || target ? back.current : search.current)?.focus();
  }, [selected, target]);

  useEffect(() => () => confirmation.current?.abort(), []);

  const firstPage = () => {
    setPage(null);
    setCursors([null]);
  };
  const retryTarget = () => {
    setTargetError("");
    setSectionState("loading");
    setAttempt((value) => value + 1);
  };
  const select = (item: CrossSiteDocumentTarget | null) => {
    confirmation.current?.abort();
    setConfirming(false);
    setTarget(null);
    setSections(null);
    setActiveSource(null);
    setChoice("");
    setTargetError("");
    setSectionState("loading");
    setSelected(item);
  };
  const switchSource = (nextSource: ReferenceSectionSource) => {
    setActiveSource(nextSource);
    const nextHeadings = crossSiteHeadingsForSource(sections, nextSource);
    setChoice((id) =>
      nextHeadings.some((heading) => heading.id === id) ? id : "",
    );
  };
  const commit = async () => {
    if (!target || confirming || !selectedTarget) return;
    const trimmed = label.trim();
    if (!trimmed) return;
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
        if (activeSource === "approved") {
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
      if (!signal.aborted)
        onPick({
          siteId: selectedTarget.siteId,
          documentId: fresh.documentId,
          ...(blockId ? { blockId } : {}),
          label: trimmed,
        });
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

  const headings = crossSiteHeadingsForSource(sections, activeSource);
  const approvedHeadingIds = new Set(
    (sections?.approvedHeadings ?? []).map((heading) => heading.id),
  );
  const canSwitchSource = Boolean(
    sections?.approved &&
    sections?.draft &&
    !headingsEqual(sections.draftHeadings, sections.approvedHeadings),
  );
  const targetVariant =
    target && (referenceVariant(target, locale) ?? target.variants[0]);
  const dialogTitle = replacing ? "更换跨站点文档引用" : "插入跨站点文档引用";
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
          {detail && (
            <Button
              type="button"
              disabled={confirming || !label.trim()}
              onClick={() => void commit()}
            >
              {confirming ? "正在确认…" : replacing ? "更换引用" : "插入引用"}
            </Button>
          )}
        </>
      }
    >
      {!detail ? (
        <>
          <label className="min-w-0 space-y-1 text-xs">
            <span>关键词</span>
            <Input
              ref={search}
              className="w-full min-w-0"
              type="search"
              maxLength={200}
              placeholder="搜索站点名、标题或文档 ID"
              value={q}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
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
          {listError ? (
            <div role="alert" className="space-y-2 text-sm">
              <p>{listError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setListError("");
                  setAttempt((value) => value + 1);
                }}
              >
                重试
              </Button>
            </div>
          ) : !page ? (
            <p role="status" className="text-sm">
              正在读取可用的站点与文档…
            </p>
          ) : page.items.length === 0 ? (
            <p role="status" className="text-sm">
              没有匹配的可读目标
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {page.items.map((item) => {
                const hasDuplicate =
                  page.items.filter(
                    (candidate) =>
                      candidate.siteId === item.siteId &&
                      candidate.spaceName === item.spaceName &&
                      candidate.documentTitle === item.documentTitle,
                  ).length > 1;
                return (
                  <li key={item.siteId + "|" + item.documentId}>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto w-full flex-col items-start justify-start gap-0.5 whitespace-normal break-words rounded px-2 py-2 text-left hover:bg-secondary"
                      onClick={() => select(item)}
                    >
                      <span className="block text-sm font-medium">
                        {item.documentTitle}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {item.siteName} · {item.spaceName}
                        {hasDuplicate
                          ? ` · ${shortIdentifierHint(item.documentId)}`
                          : ""}
                        {item.published ? " · 已上线" : " · 未上线"}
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
            onClick={() => {
              if (initial) {
                onClose();
                return;
              }
              select(null);
            }}
          >
            {initial ? "取消" : "返回目标列表"}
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
              <p className="text-xs text-muted-foreground">
                {selected ? `目标站点 ${selected.siteName} · ` : ""}
                {locale} ·{" "}
                {sections?.approved
                  ? `已批准修订 #${sections.approved.revision}`
                  : "草稿"}
              </p>
              <fieldset className="space-y-3 text-sm" disabled={confirming}>
                <legend className="mb-2 text-xs">引用范围</legend>
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="cross-site-scope"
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
                ) : sections.variantArchived ? (
                  <p>{locale} 变体已归档，可以引用整篇文档。</p>
                ) : (
                  <>
                    {canSwitchSource && sections.approved && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant={
                            activeSource === "draft" ? "secondary" : "outline"
                          }
                          size="xs"
                          onClick={() => switchSource("draft")}
                        >
                          最新草稿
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
                    {activeSource === "draft" && (
                      <p className="text-xs text-muted-foreground">
                        草稿章节可先建立引用，发布与跳转前需批准并发布目标文档。
                      </p>
                    )}
                    {headings.length === 0 && (
                      <p>当前版本暂无标题章节，可以引用整篇文档。</p>
                    )}
                    {headings.map((heading) => {
                      const isDraftOnly =
                        activeSource === "draft" &&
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
                            name="cross-site-scope"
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
              <label className="block space-y-1.5 text-[13px] font-medium">
                <span>作者文字（链接显示的文字，必填）</span>
                <Input
                  className="w-full min-w-0"
                  type="text"
                  maxLength={200}
                  value={label}
                  onChange={(event) => {
                    setLabelTouched(true);
                    setLabel(event.target.value);
                  }}
                />
              </label>
            </>
          )}
        </>
      )}
    </ModalDialog>
  );
}
