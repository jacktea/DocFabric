import { useEffect, useRef, useState } from "react";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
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
import type { KDocNode } from "@docfabric/kdoc-renderer";
import {
  EditorError,
  HttpEditorService,
  type EditorService,
  type ReferenceDocument,
  type ReferenceDocumentPage,
  type ReferenceSpace,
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

const editorialLabel = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

export function DocumentReferencePicker({
  service,
  projectId,
  locale,
  source,
  sourceSpaceName,
  replacing,
  onClose,
  onPick,
}: {
  service: EditorService;
  projectId: string;
  locale: string;
  source?: ReferenceDocument;
  sourceSpaceName?: string;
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
  const [revision, setRevision] = useState<Revision | null>(null);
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
        setRevision(null);
        setChoice("");
        setTargetError(
          error instanceof EditorError && [401, 403, 404].includes(error.status)
            ? referenceUnavailable
            : "无法读取目标文档。",
        );
        return;
      }
      try {
        const approved = await readApprovedReference(
          service,
          document,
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
    setRevision(null);
    setChoice("");
    setTargetError("");
    setSectionState("loading");
    if (!id) firstPage();
    setSelectedId(id);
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
      if (!signal.aborted) onPick(fresh.documentId, blockId);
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
  const dialogTitle = replacing ? "更换文档引用" : "插入文档引用";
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
                  <SelectTrigger
                    aria-label="知识空间"
                    className="w-full min-w-0"
                  >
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
                        className="w-full break-words rounded text-left hover:bg-secondary px-2 py-2"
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
                      <p className="text-xs">
                        {locale} · 已批准修订 #{revision.revision}
                      </p>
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
                            name="reference-scope"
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
                <div className="flex justify-end">
                  <Button
                    type="button"
                    disabled={confirming}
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
