import { useEffect, useMemo, useRef, useState } from "react";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import {
  attachKdocMermaid,
  attachKdocTabs,
  renderKdocHtml,
} from "@docfabric/kdoc-renderer";
import "@docfabric/kdoc-renderer/styles.css";
import {
  prepareKdocPreview,
  type KdocPreviewHost,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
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
  resolveSelectableBlockId,
  toKdocPreviewNodes,
  type CurrentDocumentContext,
  type ReferenceBlock,
  type ReferenceSections,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";
import { canonicalJsonString } from "../../utils/canonicalJson.ts";
import {
  filterReferenceCandidatesByMode,
  isWholeDocumentOnlyTarget,
  resolveFileTypeLabel,
} from "../spaces/fileDocumentModel.ts";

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
  previewHost,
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
  /** Live display services: the read-only preview resolves images/snippets. */
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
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
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewState, setPreviewState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [previewError, setPreviewError] = useState("");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const confirmation = useRef<AbortController | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previewContainer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    (selectedId ? back.current : search.current)?.focus();
  }, [selectedId]);

  useEffect(() => () => confirmation.current?.abort(), []);

  useEffect(() => {
    if (selectedId) return;
    let request: AbortController | undefined;
    let refreshSeq = 0;
    let inFlight = false;
    const refresh = async (options?: { throwOnError?: boolean }) => {
      if (inFlight) return;
      inFlight = true;
      const n = ++refreshSeq;
      const controller = (request = new AbortController());
      const { signal } = controller;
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
        inFlight = false;
        return;
      }
      try {
        const [result, optionsList] = await Promise.all([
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
        ]);
        if (signal.aborted || n !== refreshSeq) return;
        setPage(result);
        setSpaces(optionsList);
      } catch (error) {
        if (signal.aborted || n !== refreshSeq) return;
        // Keep the previous page visible while a background revalidation
        // fails; only the retry banner changes.
        setListError(true);
        if (options?.throwOnError) throw error;
      } finally {
        if (n === refreshSeq) inFlight = false;
      }
    };
    let scheduled = 0;
    const revalidate = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      // focus and visibilitychange may both fire; debounce to one refresh.
      window.clearTimeout(scheduled);
      scheduled = window.setTimeout(() => {
        scheduled = 0;
        void refresh();
      }, 250);
    };
    const debounce = window.setTimeout(() => void refresh(), 200);
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: referenceRefreshMs,
      maxDelayMs: referenceRefreshMs,
      immediate: false,
      poll: async () => {
        await refresh({ throwOnError: true });
        return true;
      },
      onError: () => {
        // The list error banner is already set; polling halts on terminal
        // 401/403/404 instead of hammering the endpoint.
      },
    });
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      refreshSeq++;
      request?.abort();
      clearTimeout(debounce);
      clearTimeout(scheduled);
      controller.abort();
      stop();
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
    let refreshSeq = 0;
    let inFlight = false;
    const refresh = async (options?: { throwOnError?: boolean }) => {
      if (inFlight) return;
      inFlight = true;
      const n = ++refreshSeq;
      const controller = (request = new AbortController());
      const { signal } = controller;
      let document: ReferenceDocument;
      try {
        document = await readReferenceTarget(
          service,
          projectId,
          selectedId,
          signal,
        );
        if (signal.aborted || n !== refreshSeq) return;
        setTarget(document);
        setTargetError("");
        if (
          document.documentKind === "file" ||
          document.documentKind === "board"
        ) {
          setSections(null);
          setActiveSource(null);
          setSectionState("ready");
          setChoice("");
          if (n === refreshSeq) inFlight = false;
          return;
        }
      } catch (error) {
        if (signal.aborted || n !== refreshSeq) return;
        if (
          error instanceof EditorError &&
          [401, 403, 404].includes(error.status)
        ) {
          setTarget(null);
          setSections(null);
          setActiveSource(null);
          setChoice("");
          setTargetError(referenceUnavailable);
        } else {
          setTargetError("无法读取目标文档。");
        }
        if (n === refreshSeq) inFlight = false;
        if (options?.throwOnError) throw error;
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
        if (signal.aborted || n !== refreshSeq) return;
        setSections(loaded);
        setActiveSource(loaded.defaultSource);
        setSectionState("ready");
        const nextBlocks = blocksForSource(loaded, loaded.defaultSource);
        setChoice((id) =>
          nextBlocks.some((block) => block.id === id) ? id : "",
        );
      } catch (error) {
        if (signal.aborted || n !== refreshSeq) return;
        if (
          error instanceof EditorError &&
          [401, 403, 404].includes(error.status)
        ) {
          setTarget(null);
          setSections(null);
          setActiveSource(null);
          setChoice("");
          setTargetError(referenceUnavailable);
        } else {
          // Do not blank the sections while a background refresh fails.
          setSectionState("error");
        }
        if (options?.throwOnError) throw error;
      } finally {
        if (n === refreshSeq) inFlight = false;
      }
    };
    let scheduled = 0;
    const revalidate = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      window.clearTimeout(scheduled);
      scheduled = window.setTimeout(() => {
        scheduled = 0;
        void refresh();
      }, 250);
    };
    void refresh();
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: referenceRefreshMs,
      maxDelayMs: referenceRefreshMs,
      immediate: false,
      poll: async () => {
        await refresh({ throwOnError: true });
        return true;
      },
      onError: () => {
        // The section error banner is already set; terminal auth errors halt.
      },
    });
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      refreshSeq++;
      request?.abort();
      clearTimeout(scheduled);
      controller.abort();
      stop();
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
  const selectableBlockIds = useMemo(
    () => new Set(blocks.map((block) => block.id)),
    [blocks],
  );
  const choiceBlock = choice
    ? (blocks.find((block) => block.id === choice) ?? null)
    : null;
  // 表格/列表的纯文本摘要可能很长：选中状态只播报前缀，避免整段表格进
  // 无障碍公告。
  const choiceSummary = choiceBlock
    ? `${choiceBlock.label}：${
        choiceBlock.preview.length > 60
          ? `${choiceBlock.preview.slice(0, 60)}…`
          : choiceBlock.preview
      }`
    : "";

  // 只读正文预览：把当前来源的正文交给共享渲染器/显示期宿主解析，与站点
  // 预览、修订全文保持同一套块框架。轮询刷新带来的同内容新对象不重新准备，
  // 否则每 15s 闪一次并丢掉滚动位置。
  const previewBody =
    activeSource === "live"
      ? (currentDocument?.body ?? null)
      : activeSource === "draft"
        ? (sections?.draft?.body ?? null)
        : activeSource === "approved"
          ? (sections?.approved?.body ?? null)
          : null;
  const previewSourceKey = useMemo(
    () => (previewBody ? canonicalJsonString(previewBody) : ""),
    [previewBody],
  );
  const previewBodyRef = useRef(previewBody);
  previewBodyRef.current = previewBody;

  useEffect(() => {
    if (!previewSourceKey) {
      setPreviewHtml("");
      setPreviewState("idle");
      setPreviewError("");
      return;
    }
    const body = previewBodyRef.current;
    if (!body) return;
    const nodes = toKdocPreviewNodes(body);
    const host =
      previewHost && "current" in previewHost
        ? previewHost.current
        : (previewHost ?? null);
    let canceled = false;
    let release: (() => void) | null = null;
    setPreviewHtml("");
    setPreviewState("loading");
    setPreviewError("");
    if (!host) {
      setPreviewHtml(renderKdocHtml(nodes, { emitIds: false }));
      setPreviewState("ready");
      return;
    }
    prepareKdocPreview(nodes, host)
      .then((prepared) => {
        if (canceled) {
          prepared.release();
          return;
        }
        release = prepared.release;
        setPreviewHtml(prepared.html);
        setPreviewState("ready");
      })
      .catch(() => {
        if (canceled) return;
        setPreviewHtml("");
        setPreviewState("error");
        setPreviewError("无法准备内容预览。");
      });
    return () => {
      canceled = true;
      release?.();
    };
  }, [previewSourceKey, previewHost, previewAttempt]);

  // 只读正文是注入的 HTML，不在 React 树里：渲染后把可点选/选中状态写回
  // DOM，交给样式与无障碍属性表达。仅摘录根块（blocks）可被选择，列表项、
  // 表格单元格等内部块不参与。
  useEffect(() => {
    const container = previewContainer.current;
    if (!container) return;
    for (const element of container.querySelectorAll<HTMLElement>(
      "[data-block-id]",
    )) {
      const id = element.getAttribute("data-block-id") ?? "";
      const selectable = id !== "" && selectableBlockIds.has(id);
      if (selectable) {
        element.setAttribute("data-picker-selectable", "true");
        element.setAttribute("tabindex", "0");
        element.setAttribute("role", "button");
        element.setAttribute("aria-pressed", id === choice ? "true" : "false");
        if (id === choice) element.setAttribute("data-picker-selected", "true");
        else element.removeAttribute("data-picker-selected");
      } else if (element.hasAttribute("data-picker-selectable")) {
        // Never strip a role/attribute the shared renderer owns.
        element.removeAttribute("data-picker-selectable");
        element.removeAttribute("tabindex");
        element.removeAttribute("role");
        element.removeAttribute("aria-pressed");
        element.removeAttribute("data-picker-selected");
      }
    }
  }, [previewHtml, previewState, selectableBlockIds, choice]);

  // tabs / Mermaid 与只读全文预览一样走共享渲染器的渐进增强行为。
  useEffect(() => {
    const container = previewContainer.current;
    if (!container || previewState !== "ready") return;
    const cleanups = [attachKdocTabs(container), attachKdocMermaid(container)];
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [previewHtml, previewState]);

  const previewBlockChain = (target: Element): string[] => {
    const chain: string[] = [];
    let node: Element | null = target;
    while (node && node !== previewContainer.current) {
      const id = node.getAttribute("data-block-id");
      if (id) chain.push(id);
      node = node.parentElement;
    }
    return chain;
  };
  const handlePreviewClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    // 预览里的链接/卡片不导航：点击只表达「选择这个块」。
    event.preventDefault();
    if (confirming) return;
    const target = event.target as Element | null;
    if (
      !target ||
      target.closest("[data-copy-code], [data-wrap-code], [data-collapse-code]")
    )
      return;
    const blockId = resolveSelectableBlockId(
      previewBlockChain(target),
      selectableBlockIds,
    );
    if (blockId) setChoice(blockId);
  };
  const handlePreviewKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (confirming) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as Element | null;
    if (!target || target.closest("a, button, input, select, textarea")) return;
    const blockId = resolveSelectableBlockId(
      previewBlockChain(target),
      selectableBlockIds,
    );
    if (!blockId) return;
    event.preventDefault();
    setChoice(blockId);
  };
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
      size="4xl"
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
          ) : (
            (() => {
              const visibleItems = filterReferenceCandidatesByMode(
                page.items,
                allowWholeDocument,
              );
              if (visibleItems.length === 0) {
                return (
                  <p role="status" className="text-sm">
                    没有匹配的文档
                  </p>
                );
              }
              return (
                <ul className="divide-y divide-border">
                  {visibleItems.map((item) => {
                    const isFile = item.documentKind === "file";
                    const isBoard = item.documentKind === "board";
                    const isWholeOnly = isWholeDocumentOnlyTarget(
                      item.documentKind,
                    );
                    const variant =
                      referenceVariant(item, locale) ?? item.variants[0];
                    const space = spaces.find(
                      (candidate) => candidate.spaceId === item.spaceId,
                    );
                    const titleText = isWholeOnly
                      ? (item.title ??
                        (isFile ? item.file?.originalFilename : undefined) ??
                        item.documentId)
                      : (variant?.title ?? item.documentId);
                    const hasDuplicate =
                      visibleItems.filter((candidate) => {
                        const candWhole = isWholeDocumentOnlyTarget(
                          candidate.documentKind,
                        );
                        const candIsFile = candidate.documentKind === "file";
                        const candVariant =
                          referenceVariant(candidate, locale) ??
                          candidate.variants[0];
                        const candTitle = candWhole
                          ? (candidate.title ??
                            (candIsFile
                              ? candidate.file?.originalFilename
                              : undefined) ??
                            candidate.documentId)
                          : (candVariant?.title ?? candidate.documentId);
                        return (
                          candTitle === titleText &&
                          candidate.spaceId === item.spaceId
                        );
                      }).length > 1;
                    return (
                      <li key={item.documentId}>
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-auto w-full flex-col items-start justify-start gap-0.5 whitespace-normal break-words rounded px-2 py-2 text-left hover:bg-secondary"
                          onClick={() => {
                            if (isWholeOnly && allowWholeDocument) {
                              onPick(item.documentId, null);
                              return;
                            }
                            select(item.documentId);
                          }}
                        >
                          <span className="block text-sm font-medium">
                            {titleText}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {space?.name ?? item.spaceId} ·{" "}
                            {isFile && item.file
                              ? `${resolveFileTypeLabel(item.file.extension)} · v${item.file.currentVersion} · ${editorialLabel[item.file.editorialState]}`
                              : isBoard
                                ? "独立画板"
                                : `${variant?.locale ?? ""} · ${variant ? editorialLabel[variant.editorialState] : ""}`}
                            {hasDuplicate
                              ? ` · ${shortIdentifierHint(item.documentId)}`
                              : ""}
                          </span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              );
            })()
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
                {target.documentKind === "file" ||
                target.documentKind === "board"
                  ? (target.title ?? target.documentId)
                  : targetVariant?.title}
              </h3>
              {allowWholeDocument && (
                <p className="text-xs text-muted-foreground">
                  {target.documentKind === "board"
                    ? "独立画板支持整篇链接：点击「链接整篇文档」即可在正文中引用此画板。"
                    : target.documentKind === "file"
                      ? "文件文档支持整篇链接：点击「链接整篇文档」即可在正文中引用此文件。"
                      : "行内文档链接可以不指定段落：使用「链接整篇文档」直接跳到目标文档顶部。"}
                </p>
              )}
              {target.documentKind === "file" ||
              target.documentKind === "board" ? null : (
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
                          <p>
                            可直接引用本页刚编写的文本块，无需先走审批流程。
                          </p>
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
                      {blocks.length === 0 && (
                        <p>当前版本没有可引用的文本块。</p>
                      )}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <p className="text-xs text-muted-foreground">
                            点击正文中的文本块选择引用范围；图片、片段与引用卡片不可作为段落引用。
                          </p>
                          {choiceBlock && (
                            <p
                              role="status"
                              className="min-w-0 max-w-full truncate text-xs text-foreground"
                            >
                              已选择 · {choiceSummary}
                            </p>
                          )}
                        </div>
                        {previewState === "error" ? (
                          <div role="alert" className="space-y-2 text-sm">
                            <p>{previewError || "无法准备内容预览。"}</p>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setPreviewAttempt((value) => value + 1)
                              }
                            >
                              重试内容预览
                            </Button>
                          </div>
                        ) : previewState === "ready" ? (
                          <div className="reference-preview">
                            <div
                              ref={previewContainer}
                              role="group"
                              aria-label="目标文档只读预览"
                              data-testid="reference-block-preview"
                              className="kdoc-body max-h-[52vh] min-h-[200px] select-text overflow-y-auto rounded-lg border border-border p-4 text-left focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
                              onClick={handlePreviewClick}
                              onKeyDown={handlePreviewKeyDown}
                              dangerouslySetInnerHTML={{ __html: previewHtml }}
                            />
                          </div>
                        ) : previewState === "loading" ? (
                          <p
                            role="status"
                            className="text-sm text-muted-foreground"
                          >
                            正在准备内容预览…
                          </p>
                        ) : (
                          <p className="text-sm text-muted-foreground">
                            当前来源没有可显示的正文内容。
                          </p>
                        )}
                      </div>
                    </>
                  )}
                </fieldset>
              )}
            </>
          )}
        </>
      )}
    </ModalDialog>
  );
}
