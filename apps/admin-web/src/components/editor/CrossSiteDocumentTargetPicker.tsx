import { useEffect, useRef, useState } from "react";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import { Input } from "@docfabric/ui/components/input";
import { ModalDialog } from "../patterns/index.ts";
import { shortIdentifierHint } from "../patterns/patternHelpers.ts";
import type { KDocNode } from "@docfabric/kdoc-renderer";
import {
  EditorError,
  HttpEditorService,
  type CrossSiteDocumentTarget,
  type CrossSiteDocumentTargetPage,
  type EditorService,
  type ReferenceDocument,
  type Revision,
} from "../../services/editorService.ts";
import {
  readApprovedReference,
  readReferenceTarget,
  referenceHeadings,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
} from "../../editor/documentReference.ts";

export interface CrossSiteDocumentPick {
  siteId: string;
  documentId: string;
  blockId?: string;
  label: string;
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
  const [revision, setRevision] = useState<Revision | null>(null);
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
        setRevision(null);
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
        const approved = await readApprovedReference(
          service,
          document_,
          locale,
          signal,
        );
        if (signal.aborted) return;
        setRevision(approved);
        setSectionState("ready");
        setChoice((id) =>
          approved &&
          referenceHeadings(approved.body.content as KDocNode[]).some(
            (heading) => heading.id === id,
          )
            ? id
            : "",
        );
      } catch (error) {
        if (signal.aborted) return;
        setRevision(null);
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
      setRevision(null);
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
    setRevision(null);
    setChoice("");
    setTargetError("");
    setSectionState("loading");
    setSelected(item);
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
        const approved = await readApprovedReference(
          service,
          fresh,
          locale,
          signal,
        );
        if (!approved || approved.revision !== revision?.revision) {
          if (signal.aborted) return;
          setChoice("");
          setRevision(null);
          retryTarget();
          return;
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
      setRevision(null);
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

  const headings = revision
    ? referenceHeadings(revision.body.content as KDocNode[])
    : [];
  const targetVariant =
    target && (referenceVariant(target, locale) ?? target.variants[0]);
  const dialogTitle = replacing ? "更换跨站点文档引用" : "插入跨站点文档引用";
  return (
    <ModalDialog
      label={dialogTitle}
      onClose={onClose}
      panelClassName="console-palette w-[min(560px,90vw)] max-h-[85vh] bg-card text-card-foreground rounded-xl shadow-2xl border border-border p-0 overflow-hidden flex flex-col"
    >
      <div className="p-5 border-b border-border flex justify-between items-center shrink-0">
        <h2 className="font-semibold text-foreground">{dialogTitle}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭对话框"
          onClick={onClose}
        >
          <ConsoleIcon name="close" size={14} />
        </Button>
      </div>
      <div className="p-5 space-y-4 overflow-y-auto overflow-x-hidden min-h-0 flex-1">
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
                        className="w-full break-words rounded px-2 py-2 text-left hover:bg-secondary"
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
                  {locale} · 已批准修订
                  {revision ? ` #${revision.revision}` : "（无）"}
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
                      <p>无法读取已批准章节。</p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={retryTarget}
                      >
                        重试章节读取
                      </Button>
                    </div>
                  ) : revision ? (
                    <>
                      {headings.length === 0 && <p>此修订没有标题章节。</p>}
                      {headings.map((heading) => (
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
                          <span className="min-w-0">{heading.title}</span>
                        </label>
                      ))}
                    </>
                  ) : (
                    <p>{locale} 没有可选的已批准章节。可以引用整篇文档。</p>
                  )}
                </fieldset>
                <label className="block space-y-1 text-xs">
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
                <div className="flex justify-end">
                  <Button
                    type="button"
                    disabled={confirming || !label.trim()}
                    onClick={() => void commit()}
                  >
                    {confirming
                      ? "正在确认…"
                      : replacing
                        ? "更换引用"
                        : "插入引用"}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
