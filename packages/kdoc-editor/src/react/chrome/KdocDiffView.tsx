// 通用两版 KDoc 内容对比多视图组件（P2-T100）。
// 宿主负责决定比较哪两版（草稿 / 最近已批准修订 / 任意历史 Revision），
// 引擎层通过 buildKdocDocumentDiff / buildKdocSourceDiff / diffRender 提供
// 融合对比、并排对齐网格、规范 Markdown 源码 Diff、章节大纲、变更步进与内置全屏。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { attachKdocMermaid } from "@docfabric/kdoc-renderer";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { Badge } from "@docfabric/ui/components/badge";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  assetPreviews,
  isImageMediaType,
} from "../../core/assetPreviewStore.ts";
import {
  createAttachmentDisplayContext,
  resolveAttachmentMeta,
} from "../../core/attachmentDisplay.ts";
import {
  buildKdocDocumentDiff,
  type KdocBlockDiff,
  type KdocDiffOutlineItem,
} from "../../core/diff.ts";
import {
  collectKdocDiffAssetRefs,
  renderBlockDiffHtml,
  renderSourceDiffHtml,
  renderSplitSideBlockHtml,
  type KdocDiffAssetRefs,
  type KdocDiffRenderOptions,
  type KdocDiffResolvedAssets,
  type KdocDiffResolvedAttachment,
  type KdocDiffResolvedDocument,
  type KdocDiffResolvedDrawing,
  type KdocDiffResolvedImage,
  type KdocDiffResolvedSnippet,
} from "../../core/diffRender.ts";
import { buildKdocSourceDiff } from "../../core/kdocToMarkdown.ts";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "../../core/services.ts";

export type KdocDiffViewMode = "unified" | "split" | "source";

export interface KdocDiffHeaderExtraView {
  id: string;
  label: string;
  render: () => ReactNode;
}

export interface KdocDiffViewProps {
  left: { label: string; blocks: readonly JSONContent[] };
  right: { label: string; blocks: readonly JSONContent[] };
  emptyCopy?: string;
  /** 默认视图模式，默认 "unified"。 */
  defaultViewMode?: KdocDiffViewMode;
  /** 受控视图模式（支持扩展视图 id）。 */
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  /** 是否开启阶段 2 局部窗口相似度二次配对，默认 true。 */
  enableSimilarityMatch?: boolean;
  /** 是否默认折叠未变更上下文块，默认 true。 */
  collapseUnchanged?: boolean;
  /** 宿主扩展视图标签（如 RevisionReview 的「只读全文」）。 */
  headerExtraViews?: readonly KdocDiffHeaderExtraView[];
  /** 全屏模式："internal"（组件内置浮层）或 "controlled"（交由宿主如 zenMode 控制）。 */
  fullscreenMode?: "internal" | "controlled";
  /** 受控全屏态。 */
  isFullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  /** 宿主资源解析服务（支持 KdocPreviewHost 或 KdocPreviewHostRef）。 */
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  /** 可选自定义异步资源解析器（与 previewHost 可单独或配合使用）。 */
  resolveAssets?: (refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>;
  /** 外部深链高亮块 ID。 */
  highlightedBlockId?: string | null;
  /** 可选文档语言（缺省沿用 previewHost.locale 或中文兜底）。 */
  locale?: string;
  className?: string;
}

const NARROW_SPLIT_BREAKPOINT = 768;
const COMPACT_SPLIT_HINT_BREAKPOINT = 1040;

function unwrapPreviewHost(
  host: KdocPreviewHost | KdocPreviewHostRef | null | undefined,
): KdocPreviewHost | null {
  if (!host) return null;
  if ("current" in host) return host.current;
  return host;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function findBlockAttrPairs(
  blocks: readonly JSONContent[],
  type: "snippetRef",
): Array<{ snippetId: string; revision: number }> {
  const pairs: Array<{ snippetId: string; revision: number }> = [];
  const walk = (nodes: readonly JSONContent[]) => {
    for (const node of nodes) {
      if (node.type === type && typeof node.attrs?.snippetId === "string") {
        const rev =
          typeof node.attrs.revision === "number" &&
          Number.isInteger(node.attrs.revision)
            ? node.attrs.revision
            : 0;
        pairs.push({ snippetId: node.attrs.snippetId, revision: rev });
      }
      if (Array.isArray(node.content)) walk(node.content);
    }
  };
  walk(blocks);
  return pairs;
}

function mergeResolvedAssets(
  base: KdocDiffResolvedAssets | undefined,
  extra: KdocDiffResolvedAssets | undefined,
): KdocDiffResolvedAssets {
  if (!base) return extra ?? {};
  if (!extra) return base;
  const toMap = <T,>(
    a: ReadonlyMap<string, T> | Record<string, T> | undefined,
    b: ReadonlyMap<string, T> | Record<string, T> | undefined,
  ): Map<string, T> => {
    const out = new Map<string, T>();
    const add = (
      src: ReadonlyMap<string, T> | Record<string, T> | undefined,
    ) => {
      if (!src) return;
      if (src instanceof Map) {
        for (const [k, v] of src) out.set(k, v);
      } else {
        for (const [k, v] of Object.entries(src)) out.set(k, v);
      }
    };
    add(a);
    add(b);
    return out;
  };
  return {
    images: toMap(base.images, extra.images),
    drawings: toMap(base.drawings, extra.drawings),
    attachments: toMap(base.attachments, extra.attachments),
    snippets: toMap(base.snippets, extra.snippets),
    snippetDiffs: toMap(base.snippetDiffs, extra.snippetDiffs),
    documents: toMap(base.documents, extra.documents),
  };
}

function outlineToneIndicator(item: KdocDiffOutlineItem): string {
  if (!item.hasChanges) return "";
  switch (item.dominantChange) {
    case "added":
      return "+";
    case "removed":
      return "-";
    case "moved":
      return "↕";
    default:
      return "~";
  }
}

export function KdocDiffView({
  left,
  right,
  emptyCopy = "两版内容相同。",
  defaultViewMode = "unified",
  viewMode: controlledViewMode,
  onViewModeChange,
  enableSimilarityMatch = true,
  collapseUnchanged = true,
  headerExtraViews,
  fullscreenMode = "internal",
  isFullscreen: controlledFullscreen,
  onFullscreenChange,
  previewHost,
  resolveAssets,
  highlightedBlockId,
  locale,
  className,
}: KdocDiffViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);

  const [internalViewMode, setInternalViewMode] =
    useState<string>(defaultViewMode);
  const activeViewId = controlledViewMode ?? internalViewMode;

  const setViewId = useCallback(
    (nextMode: string) => {
      if (controlledViewMode === undefined) {
        setInternalViewMode(nextMode);
      }
      onViewModeChange?.(nextMode);
    },
    [controlledViewMode, onViewModeChange],
  );

  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const useControlledFullscreen =
    fullscreenMode === "controlled" || controlledFullscreen !== undefined;
  const resolvedFullscreen = useControlledFullscreen
    ? Boolean(controlledFullscreen)
    : internalFullscreen;

  const toggleFullscreen = useCallback(() => {
    const next = !resolvedFullscreen;
    if (!useControlledFullscreen) {
      setInternalFullscreen(next);
    }
    onFullscreenChange?.(next);
  }, [onFullscreenChange, resolvedFullscreen, useControlledFullscreen]);

  // 折叠与局部展开状态
  const [expandAllContext, setExpandAllContext] = useState(!collapseUnchanged);
  useEffect(() => {
    setExpandAllContext(!collapseUnchanged);
  }, [collapseUnchanged]);

  const [expandedContextGroups, setExpandedContextGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedTableRowGroups, setExpandedTableRowGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedCodeLineGroups, setExpandedCodeLineGroups] = useState<
    Set<string>
  >(() => new Set());
  const [expandedSourceHunks, setExpandedSourceHunks] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedTabs, setSelectedTabs] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [expandedAllTabs, setExpandedAllTabs] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedSnippets, setExpandedSnippets] = useState<Set<string>>(
    () => new Set(),
  );

  // 当两侧文档输入变化时重置局部交互状态
  useEffect(() => {
    setExpandedContextGroups(new Set());
    setExpandedTableRowGroups(new Set());
    setExpandedCodeLineGroups(new Set());
    setExpandedSourceHunks(new Set());
    setSelectedTabs(new Map());
    setExpandedAllTabs(new Set());
    setExpandedSnippets(new Set());
  }, [left.blocks, right.blocks]);

  // 大纲、步进器与焦点高亮状态
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [activeChangeIndex, setActiveChangeIndex] = useState(-1);
  const [focusedAnchorId, setFocusedAnchorId] = useState<string | null>(null);

  // 容器宽度监听（用于 <768px 自动退化为融合视图与 1040px 全屏提示）
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );

  useEffect(() => {
    const el = rootRef.current;
    const measure = () => {
      const rectWidth = el?.getBoundingClientRect().width ?? 0;
      const winWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
      setContainerWidth(rectWidth > 0 ? rectWidth : winWidth);
    };
    measure();

    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect?.width ?? 0;
        if (entryWidth > 0) {
          setContainerWidth(entryWidth);
        } else {
          measure();
        }
      });
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [resolvedFullscreen]);

  // 异步解析两侧图片 / 附件 / 片段 / 文档标题
  const [resolvedAssets, setResolvedAssets] = useState<KdocDiffResolvedAssets>(
    {},
  );
  const hostInstance = unwrapPreviewHost(previewHost);
  const effectiveLocale = locale ?? hostInstance?.locale;

  useEffect(() => {
    const refs = collectKdocDiffAssetRefs(left.blocks, right.blocks);
    const hasRefs =
      refs.imageAssetIds.length > 0 ||
      refs.drawings.length > 0 ||
      refs.attachmentAssetIds.length > 0 ||
      refs.snippets.length > 0 ||
      refs.documentIds.length > 0;
    if (!hasRefs || (!hostInstance && !resolveAssets)) {
      setResolvedAssets({});
      return;
    }

    let cancelled = false;
    const acquiredKeys: string[] = [];
    const drawingCleanups: Array<() => void> = [];

    const run = async () => {
      let customAssets: KdocDiffResolvedAssets | undefined;
      if (resolveAssets) {
        try {
          customAssets = await resolveAssets(refs);
        } catch {
          customAssets = undefined;
        }
      }

      let hostAssets: KdocDiffResolvedAssets | undefined;
      if (hostInstance) {
        const images = new Map<string, KdocDiffResolvedImage>();
        const drawings = new Map<string, KdocDiffResolvedDrawing>();
        const attachments = new Map<string, KdocDiffResolvedAttachment>();
        const snippets = new Map<string, KdocDiffResolvedSnippet>();
        const snippetDiffs = new Map<string, readonly KdocBlockDiff[]>();
        const documents = new Map<string, KdocDiffResolvedDocument>();
        const attachmentCtx = createAttachmentDisplayContext(
          hostInstance.assetService,
        );

        await Promise.all([
          ...refs.imageAssetIds.map(async (assetId) => {
            try {
              const asset = (await hostInstance.assetService.getAsset(assetId))
                .value;
              const version = asset.currentVersion;
              const key = `${assetId}:${version}`;
              const { mediaType } = await assetPreviews.load(key, () =>
                hostInstance.assetService.getAssetVersionContent(
                  assetId,
                  version,
                ),
              );
              if (!isImageMediaType(mediaType)) return;
              const entry = assetPreviews.acquire(key);
              if (!entry) return;
              if (cancelled) {
                assetPreviews.release(key);
                return;
              }
              acquiredKeys.push(key);
              images.set(assetId, {
                src: entry.url,
                alt: asset.defaultAltText,
                name: asset.name,
              });
            } catch {
              // 不可用素材保持 honest placeholder
            }
          }),
          ...refs.drawings.map(async ({ drawingId, version }) => {
            const drawingSvc = hostInstance.drawings;
            if (!drawingSvc) return;
            const key = `${drawingId}:${version}`;
            try {
              if (drawingSvc.getDrawingPreview) {
                const preview = await drawingSvc.getDrawingPreview(
                  drawingId,
                  version,
                );
                if (!preview?.src) return;
                if (cancelled) {
                  preview.release?.();
                  return;
                }
                if (preview.release) drawingCleanups.push(preview.release);
                drawings.set(key, {
                  src: preview.src,
                  ...(preview.title ? { title: preview.title } : {}),
                });
                return;
              }
              const url = drawingSvc.getRevisionSvgUrl(drawingId, version);
              if (url) drawings.set(key, { src: url });
            } catch {
              // 不可用画板保持 honest placeholder
            }
          }),
          ...refs.attachmentAssetIds.map(async (assetId) => {
            try {
              const state = await resolveAttachmentMeta(attachmentCtx, assetId);
              if (state.kind === "ready") {
                attachments.set(assetId, {
                  name: state.meta.name,
                  mediaType: state.meta.mediaType,
                  byteSize: state.meta.byteSize,
                });
              }
            } catch {
              // 忽略
            }
          }),
          ...refs.documentIds.map(async (documentId) => {
            try {
              const doc = await hostInstance.documentTitles.getDocumentTitle(
                documentId,
                hostInstance.locale,
              );
              if (doc?.title) {
                documents.set(documentId, { title: doc.title });
              }
            } catch {
              // 忽略
            }
          }),
          ...refs.snippets.map(async ({ snippetId, revision }) => {
            try {
              const [rev, name] = await Promise.all([
                hostInstance.snippets.getSnippetRevision(
                  snippetId,
                  hostInstance.locale,
                  revision,
                ),
                Promise.resolve(
                  hostInstance.snippets.getSnippetName?.(snippetId) ?? null,
                ),
              ]);
              const resolvedName = rev?.name ?? name ?? undefined;
              let blocks: JSONContent[] | undefined;
              if (rev?.body && typeof rev.body === "object") {
                const bodyObj = rev.body as Record<string, unknown>;
                if (bodyObj.schema === "kdoc") {
                  const converted = kdocToTiptap(bodyObj);
                  if (converted.ok) {
                    blocks = (converted.value.content ?? []) as JSONContent[];
                  }
                }
                if (!blocks && Array.isArray(bodyObj.content)) {
                  blocks = bodyObj.content as JSONContent[];
                }
              }
              if (resolvedName || blocks) {
                snippets.set(`${snippetId}:${revision}`, {
                  name: resolvedName,
                  rightBlocks: blocks,
                });
              }
            } catch {
              // 忽略
            }
          }),
        ]);

        // 对同块位的 snippetRef 配对生成正文 diff（若两端片段内容均可读取）
        const leftPairs = findBlockAttrPairs(left.blocks, "snippetRef");
        const rightPairs = findBlockAttrPairs(right.blocks, "snippetRef");
        const maxLen = Math.max(leftPairs.length, rightPairs.length);
        for (let i = 0; i < maxLen; i += 1) {
          const lp = leftPairs[i];
          const rp = rightPairs[i];
          if (lp && rp) {
            const lKey = `${lp.snippetId}:${lp.revision}`;
            const rKey = `${rp.snippetId}:${rp.revision}`;
            const lBlocks = snippets.get(lKey)?.rightBlocks ?? [];
            const rBlocks = snippets.get(rKey)?.rightBlocks ?? [];
            if (lBlocks.length > 0 || rBlocks.length > 0) {
              const subDiff = buildKdocDocumentDiff(lBlocks, rBlocks, {
                collapseUnchanged: false,
              });
              snippetDiffs.set(`${lKey}->${rKey}`, subDiff.blocks);
            }
          }
        }

        hostAssets = {
          images,
          drawings,
          attachments,
          snippets,
          snippetDiffs,
          documents,
        };
      }

      if (!cancelled) {
        setResolvedAssets(mergeResolvedAssets(hostAssets, customAssets));
      }
    };

    void run();
    return () => {
      cancelled = true;
      for (const key of acquiredKeys) {
        assetPreviews.release(key);
      }
      for (const fn of drawingCleanups) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    };
  }, [hostInstance, left.blocks, resolveAssets, right.blocks]);

  // 结构化差异模型
  const diffResult = useMemo(
    () =>
      buildKdocDocumentDiff(left.blocks, right.blocks, {
        enableSimilarityMatch,
        collapseUnchanged: !expandAllContext,
      }),
    [enableSimilarityMatch, expandAllContext, left.blocks, right.blocks],
  );

  // 源码 Git Diff 模型（按需或切换时计算）
  const sourceDiff = useMemo(() => {
    if (activeViewId !== "source") return null;
    return buildKdocSourceDiff(left.blocks, right.blocks, {
      collapseUnchanged: !expandAllContext,
      locale: effectiveLocale,
    });
  }, [
    activeViewId,
    effectiveLocale,
    expandAllContext,
    left.blocks,
    right.blocks,
  ]);

  // 同步外部深链高亮块
  useEffect(() => {
    if (!highlightedBlockId) return;
    const match = diffResult.blocks.find(
      (b) =>
        b.blockId === highlightedBlockId || b.anchorId === highlightedBlockId,
    );
    if (!match) return;
    if (match.collapseGroupId) {
      setExpandedContextGroups((prev) => {
        const next = new Set(prev);
        next.add(match.collapseGroupId!);
        return next;
      });
    }
    setFocusedAnchorId(match.anchorId);
    const idx = diffResult.changedBlockIds.indexOf(match.anchorId);
    if (idx !== -1) setActiveChangeIndex(idx);
  }, [diffResult.blocks, diffResult.changedBlockIds, highlightedBlockId]);

  const changedIds = diffResult.changedBlockIds;

  useEffect(() => {
    if (changedIds.length === 0) {
      setActiveChangeIndex(-1);
    } else if (activeChangeIndex >= changedIds.length) {
      setActiveChangeIndex(changedIds.length - 1);
    }
  }, [activeChangeIndex, changedIds.length]);

  const scrollToAnchor = useCallback((anchorId: string) => {
    const root = rootRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(
      `[data-diff-anchor="${anchorId}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const focusAnchor = useCallback(
    (anchorId: string, collapseGroupId?: string) => {
      if (collapseGroupId) {
        setExpandedContextGroups((prev) => {
          if (prev.has(collapseGroupId)) return prev;
          const next = new Set(prev);
          next.add(collapseGroupId);
          return next;
        });
      }
      setFocusedAnchorId(anchorId);
      const changeIdx = changedIds.indexOf(anchorId);
      if (changeIdx !== -1) {
        setActiveChangeIndex(changeIdx);
      }
      // 折叠段刚展开后等待一次帧同步再滚动居中
      requestAnimationFrame(() => scrollToAnchor(anchorId));
    },
    [changedIds, scrollToAnchor],
  );

  const stepChange = useCallback(
    (delta: 1 | -1) => {
      if (changedIds.length === 0) return;
      const nextIdx =
        activeChangeIndex === -1
          ? delta === 1
            ? 0
            : changedIds.length - 1
          : (activeChangeIndex + delta + changedIds.length) % changedIds.length;
      const targetAnchorId = changedIds[nextIdx];
      const block = diffResult.blocks.find(
        (b) => b.anchorId === targetAnchorId,
      );
      setActiveChangeIndex(nextIdx);
      focusAnchor(targetAnchorId, block?.collapseGroupId);
    },
    [activeChangeIndex, changedIds, diffResult.blocks, focusAnchor],
  );

  // Esc 分层退出全屏并恢复焦点至全屏触发按钮（若存在上层模态/抽屉/下拉则优先让其关闭）
  useEffect(() => {
    if (!resolvedFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const root = rootRef.current;
      const openOverlays = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], [data-state="open"][data-slot="sheet-content"], [data-state="open"][data-slot="select-content"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"]',
        ),
      );
      if (
        openOverlays.some(
          (el) =>
            el !== root &&
            (!root || (!el.contains(root) && !root.contains(el))),
        )
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!useControlledFullscreen) {
        setInternalFullscreen(false);
      }
      onFullscreenChange?.(false);
      requestAnimationFrame(() => {
        fullscreenBtnRef.current?.focus();
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onFullscreenChange, resolvedFullscreen, useControlledFullscreen]);

  // 全局 j/k 步进快捷键（表单/可编辑焦点或上层独立弹窗内不拦截）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key !== "j" && event.key !== "k") return;
      if (
        isEditableElement(event.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }
      // 若存在比当前 Diff 视图更上层的独立模态/抽屉对话框，则不劫持快捷键
      const openDialogs = Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
      );
      const root = rootRef.current;
      if (
        root &&
        openDialogs.some((dlg) => dlg !== root && !dlg.contains(root))
      ) {
        return;
      }
      if (changedIds.length === 0) return;
      event.preventDefault();
      stepChange(event.key === "j" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [changedIds.length, stepChange]);

  const activeExtraView = useMemo(
    () => headerExtraViews?.find((v) => v.id === activeViewId) ?? null,
    [activeViewId, headerExtraViews],
  );

  const isNarrowViewport =
    !resolvedFullscreen && containerWidth < NARROW_SPLIT_BREAKPOINT;
  const effectiveViewMode: string = activeExtraView
    ? activeExtraView.id
    : activeViewId === "split" && isNarrowViewport
      ? "unified"
      : activeViewId;

  const showNarrowSplitFallback =
    !activeExtraView && activeViewId === "split" && isNarrowViewport;
  const showCompactSplitHint =
    !activeExtraView &&
    activeViewId === "split" &&
    !resolvedFullscreen &&
    containerWidth >= NARROW_SPLIT_BREAKPOINT &&
    containerWidth < COMPACT_SPLIT_HINT_BREAKPOINT;

  const renderOptions = useMemo<KdocDiffRenderOptions>(
    () => ({
      expandedTableRowGroups,
      expandedCodeLineGroups,
      selectedTabs,
      expandedAllTabs,
      expandedSnippets,
      resolvedAssets,
      locale: effectiveLocale,
    }),
    [
      effectiveLocale,
      expandedAllTabs,
      expandedCodeLineGroups,
      expandedSnippets,
      expandedTableRowGroups,
      resolvedAssets,
      selectedTabs,
    ],
  );

  useEffect(
    () => attachKdocMermaid(rootRef.current),
    [
      diffResult,
      activeExtraView,
      activeViewId,
      expandedContextGroups,
      renderOptions,
    ],
  );

  const handleDiffBodyClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;

      const tableFoldBtn = target.closest<HTMLElement>(
        "[data-diff-expand-table-rows]",
      );
      if (tableFoldBtn) {
        const id = tableFoldBtn.getAttribute("data-diff-expand-table-rows");
        if (id) {
          setExpandedTableRowGroups((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const codeFoldBtn = target.closest<HTMLElement>(
        "[data-diff-expand-code-lines]",
      );
      if (codeFoldBtn) {
        const id = codeFoldBtn.getAttribute("data-diff-expand-code-lines");
        if (id) {
          setExpandedCodeLineGroups((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const sourceHunkBtn = target.closest<HTMLElement>(
        "[data-diff-expand-source-hunk]",
      );
      if (sourceHunkBtn) {
        const id = sourceHunkBtn.getAttribute("data-diff-expand-source-hunk");
        if (id) {
          setExpandedSourceHunks((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }
        return;
      }

      const tabBtn = target.closest<HTMLElement>("[data-diff-tab-index]");
      if (tabBtn) {
        const blockAnchor = tabBtn.getAttribute("data-diff-tabs-block");
        const tabIdx = Number(tabBtn.getAttribute("data-diff-tab-index"));
        if (blockAnchor && Number.isInteger(tabIdx)) {
          setSelectedTabs((prev) => {
            const next = new Map(prev);
            next.set(blockAnchor, tabIdx);
            return next;
          });
        }
        return;
      }

      const tabExpandAllBtn = target.closest<HTMLElement>(
        "[data-diff-tabs-expand-all]",
      );
      if (tabExpandAllBtn) {
        const blockAnchor = tabExpandAllBtn.getAttribute(
          "data-diff-tabs-expand-all",
        );
        if (blockAnchor) {
          setExpandedAllTabs((prev) => {
            const next = new Set(prev);
            if (next.has(blockAnchor)) next.delete(blockAnchor);
            else next.add(blockAnchor);
            return next;
          });
        }
        return;
      }

      const snippetToggleBtn = target.closest<HTMLElement>(
        "[data-diff-toggle-snippet]",
      );
      if (snippetToggleBtn) {
        const blockAnchor = snippetToggleBtn.getAttribute(
          "data-diff-toggle-snippet",
        );
        if (blockAnchor) {
          setExpandedSnippets((prev) => {
            const next = new Set(prev);
            if (next.has(blockAnchor)) next.delete(blockAnchor);
            else next.add(blockAnchor);
            return next;
          });
        }
      }
    },
    [],
  );

  const toggleAllContext = useCallback(() => {
    setExpandAllContext((prev) => {
      const next = !prev;
      if (!next) {
        setExpandedContextGroups(new Set());
      }
      return next;
    });
  }, []);

  const expandContextGroup = useCallback((groupId: string) => {
    setExpandedContextGroups((prev) => {
      const next = new Set(prev);
      next.add(groupId);
      return next;
    });
  }, []);

  const hasCollapsibleContext =
    diffResult.stats.collapsedBlocks > 0 || expandAllContext;

  const isWideTocDock =
    resolvedFullscreen || containerWidth >= COMPACT_SPLIT_HINT_BREAKPOINT;

  const stepperDisplayIndex =
    changedIds.length === 0 ? 0 : Math.max(0, activeChangeIndex + 1);

  const renderOutlinePanel = () => (
    <nav
      className="kdoc-diff-toc-nav"
      aria-label="章节级变更目录"
      data-diff-outline-panel=""
    >
      <div className="kdoc-diff-toc-head">
        <span className="kdoc-diff-toc-title">变更目录</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="关闭变更目录"
          data-diff-outline-close=""
          onClick={() => setOutlineOpen(false)}
        >
          <ConsoleIcon name="close" size={14} />
        </Button>
      </div>
      {diffResult.outline.length === 0 ? (
        <p className="kdoc-diff-toc-empty">当前文档无 H1～H3 章节标题。</p>
      ) : (
        <ul className="kdoc-diff-toc-list">
          {diffResult.outline.map((item) => {
            const indicator = outlineToneIndicator(item);
            const isActive = focusedAnchorId === item.blockAnchorId;
            return (
              <li
                key={item.id}
                className={`kdoc-diff-toc-li kdoc-diff-toc-level-${item.level}`}
              >
                <Button
                  variant="ghost"
                  size="xs"
                  data-diff-toc-anchor={item.blockAnchorId}
                  aria-current={isActive ? "location" : undefined}
                  className={`kdoc-diff-toc-item h-auto w-full justify-between whitespace-normal text-left${
                    isActive ? " is-active" : ""
                  }`}
                  onClick={() => {
                    focusAnchor(item.blockAnchorId, item.collapseGroupId);
                    if (!isWideTocDock) setOutlineOpen(false);
                  }}
                >
                  <span className="kdoc-diff-toc-text">{item.text}</span>
                  {item.hasChanges && (
                    <Badge
                      variant={
                        item.dominantChange === "removed"
                          ? "destructive"
                          : item.dominantChange === "added"
                            ? "success"
                            : "warning"
                      }
                      className="shrink-0 px-1.5 py-0 text-[10px]"
                    >
                      {indicator}
                      {item.changeCount}
                    </Badge>
                  )}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );

  const sourceHtmlObj = useMemo(() => {
    if (!sourceDiff) return null;
    return { __html: renderSourceDiffHtml(sourceDiff, expandedSourceHunks) };
  }, [expandedSourceHunks, sourceDiff]);

  const rootClassName = [
    "kdoc-diff",
    resolvedFullscreen && !useControlledFullscreen
      ? "kdoc-diff-fullscreen"
      : "",
    resolvedFullscreen && useControlledFullscreen
      ? "kdoc-diff-host-fullscreen"
      : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rootRef}
      className={rootClassName}
      data-kdoc-diff=""
      data-view-mode={effectiveViewMode}
      data-fullscreen={resolvedFullscreen ? "true" : "false"}
      role={
        resolvedFullscreen && !useControlledFullscreen ? "dialog" : undefined
      }
      aria-modal={
        resolvedFullscreen && !useControlledFullscreen ? "true" : undefined
      }
      aria-label={
        resolvedFullscreen && !useControlledFullscreen
          ? "全屏差异对比"
          : undefined
      }
    >
      {/* 吸顶控制栏 */}
      <div
        className="kdoc-diff-toolbar"
        role="toolbar"
        aria-label="差异对比控制栏"
      >
        <div className="kdoc-diff-toolbar-row">
          <div className="kdoc-diff-versions">
            <span className="kdoc-diff-version-label">{left.label}</span>
            <span className="kdoc-diff-version-arrow" aria-hidden="true">
              →
            </span>
            <span className="kdoc-diff-version-label">{right.label}</span>
          </div>

          <div
            className="kdoc-diff-view-tabs"
            role="tablist"
            aria-label="对比视图切换"
          >
            <Button
              variant={activeViewId === "unified" ? "secondary" : "ghost"}
              size="xs"
              role="tab"
              aria-selected={activeViewId === "unified"}
              data-diff-view-tab="unified"
              onClick={() => setViewId("unified")}
            >
              <ConsoleIcon name="view_list" size={14} />
              融合对比
            </Button>
            <Button
              variant={activeViewId === "split" ? "secondary" : "ghost"}
              size="xs"
              role="tab"
              aria-selected={activeViewId === "split"}
              data-diff-view-tab="split"
              onClick={() => setViewId("split")}
            >
              <ConsoleIcon name="compare_arrows" size={14} />
              并排对比
            </Button>
            <Button
              variant={activeViewId === "source" ? "secondary" : "ghost"}
              size="xs"
              role="tab"
              aria-selected={activeViewId === "source"}
              data-diff-view-tab="source"
              onClick={() => setViewId("source")}
            >
              <ConsoleIcon name="code" size={14} />
              源码对比
            </Button>
            {headerExtraViews?.map((extra) => (
              <Button
                key={extra.id}
                variant={activeViewId === extra.id ? "secondary" : "ghost"}
                size="xs"
                role="tab"
                aria-selected={activeViewId === extra.id}
                data-diff-view-tab={extra.id}
                onClick={() => setViewId(extra.id)}
              >
                <ConsoleIcon name="article" size={14} />
                {extra.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="kdoc-diff-toolbar-row">
          <div className="kdoc-diff-stats" aria-label="差异统计">
            {changedIds.length === 0 ? (
              <Badge variant="outline" data-diff-stat="empty">
                0 处变更
              </Badge>
            ) : (
              <>
                {diffResult.stats.added > 0 && (
                  <Badge variant="success" data-diff-stat="added">
                    +{diffResult.stats.added} 新增
                  </Badge>
                )}
                {diffResult.stats.modified > 0 && (
                  <Badge variant="warning" data-diff-stat="modified">
                    ~{diffResult.stats.modified} 修改
                  </Badge>
                )}
                {diffResult.stats.moved > 0 && (
                  <Badge variant="info" data-diff-stat="moved">
                    ↕{diffResult.stats.moved} 移动
                  </Badge>
                )}
                {diffResult.stats.removed > 0 && (
                  <Badge variant="destructive" data-diff-stat="removed">
                    -{diffResult.stats.removed} 删除
                  </Badge>
                )}
              </>
            )}
          </div>

          <div className="kdoc-diff-actions">
            {!activeExtraView && hasCollapsibleContext && (
              <Button
                variant="outline"
                size="xs"
                data-diff-toggle-collapse=""
                aria-pressed={expandAllContext}
                onClick={toggleAllContext}
              >
                <ConsoleIcon name="unfold_more" size={14} />
                {expandAllContext ? "折叠未变更" : "展开全部"}
              </Button>
            )}

            {!activeExtraView && activeViewId !== "source" && (
              <div
                className="kdoc-diff-stepper"
                role="group"
                aria-label="变更位置步进"
              >
                <Button
                  variant="outline"
                  size="xs"
                  data-diff-step="prev"
                  aria-label="上一处变更"
                  disabled={changedIds.length === 0}
                  onClick={() => stepChange(-1)}
                >
                  <ConsoleIcon name="arrow_upward" size={13} />
                  上一处
                </Button>
                <span
                  className="kdoc-diff-stepper-count"
                  aria-live="polite"
                  data-diff-step-counter=""
                >
                  {stepperDisplayIndex} / {changedIds.length}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  data-diff-step="next"
                  aria-label="下一处变更"
                  disabled={changedIds.length === 0}
                  onClick={() => stepChange(1)}
                >
                  下一处
                  <ConsoleIcon name="arrow_downward" size={13} />
                </Button>
              </div>
            )}

            {!activeExtraView && activeViewId !== "source" && (
              <Button
                variant={outlineOpen ? "secondary" : "outline"}
                size="xs"
                data-diff-outline-toggle=""
                aria-expanded={outlineOpen}
                onClick={() => setOutlineOpen((v) => !v)}
              >
                <ConsoleIcon name="panel_left" size={14} />
                目录
                {diffResult.outline.length > 0 && (
                  <span className="kdoc-diff-outline-count">
                    ({diffResult.outline.length})
                  </span>
                )}
              </Button>
            )}

            <Button
              ref={fullscreenBtnRef}
              variant={
                resolvedFullscreen
                  ? "secondary"
                  : showCompactSplitHint
                    ? "default"
                    : "outline"
              }
              size="xs"
              data-diff-fullscreen-toggle=""
              aria-pressed={resolvedFullscreen}
              onClick={toggleFullscreen}
            >
              <ConsoleIcon
                name={resolvedFullscreen ? "close" : "open_in_full"}
                size={14}
              />
              {resolvedFullscreen ? "退出全屏" : "全屏对比"}
            </Button>
          </div>
        </div>

        {/* 窄/弹层大纲浮层 */}
        {outlineOpen && !isWideTocDock && !activeExtraView && (
          <div className="kdoc-diff-toc-popover">{renderOutlinePanel()}</div>
        )}
      </div>

      {/* 响应式提示条 */}
      {showNarrowSplitFallback && (
        <div
          className="kdoc-diff-notice"
          role="status"
          data-diff-narrow-fallback=""
        >
          <ConsoleIcon name="info" size={15} />
          <span>
            当前视口宽度较窄（&lt; 768px），并排对比已自动降级为融合视图。
          </span>
        </div>
      )}
      {showCompactSplitHint && (
        <div
          className="kdoc-diff-notice"
          role="status"
          data-diff-compact-hint=""
        >
          <ConsoleIcon name="info" size={15} />
          <span>
            当前容器较紧凑（&lt;
            1040px），可点击右上角「全屏对比」获得更宽敞的双栏对照空间。
          </span>
        </div>
      )}

      {/* 主体区：可选左侧停靠目录 + 差异内容 */}
      <div className="kdoc-diff-workspace">
        {outlineOpen && isWideTocDock && !activeExtraView && (
          <aside className="kdoc-diff-toc-sidebar" aria-label="章节变更目录">
            {renderOutlinePanel()}
          </aside>
        )}

        <div
          className="kdoc-diff-body kdoc-body"
          role="region"
          tabIndex={0}
          aria-label="文档差异内容"
          onClick={handleDiffBodyClick}
        >
          {activeExtraView ? (
            <div
              className="kdoc-diff-extra-view"
              data-diff-extra-view={activeExtraView.id}
            >
              {activeExtraView.render()}
            </div>
          ) : (
            <>
              {changedIds.length === 0 && (
                <div className="kdoc-diff-empty-banner" role="status">
                  {emptyCopy}
                </div>
              )}

              {effectiveViewMode === "source" && sourceDiff && (
                <div className="kdoc-diff-source-view" data-diff-source-view="">
                  {sourceDiff.truncated && (
                    <div className="kdoc-diff-notice" role="status">
                      <ConsoleIcon name="info" size={15} />
                      <span>文档源码较长，超长区间已切换为分段摘要展示。</span>
                    </div>
                  )}
                  {sourceHtmlObj && (
                    <div dangerouslySetInnerHTML={sourceHtmlObj} />
                  )}
                </div>
              )}

              {effectiveViewMode === "unified" && (
                <div
                  className="kdoc-diff-unified-view"
                  data-diff-unified-view=""
                >
                  {diffResult.segments.map((seg) => {
                    if (
                      seg.kind === "collapsed" &&
                      !expandedContextGroups.has(seg.id)
                    ) {
                      return (
                        <div
                          key={seg.id}
                          className="kdoc-diff-context-fold"
                          data-diff-collapse-group={seg.id}
                        >
                          <Button
                            variant="ghost"
                            size="xs"
                            className="kdoc-diff-context-fold-btn h-auto w-full py-1.5"
                            data-diff-expand-context={seg.id}
                            onClick={() => expandContextGroup(seg.id)}
                          >
                            ↕ 展开中间 {seg.count} 个未变更块
                          </Button>
                        </div>
                      );
                    }
                    const blocksToRender =
                      seg.kind === "collapsed" ? seg.blocks : [seg.block];
                    return blocksToRender.map((block) => (
                      <UnifiedBlockSlot
                        key={block.anchorId}
                        block={block}
                        isFocused={focusedAnchorId === block.anchorId}
                        options={renderOptions}
                      />
                    ));
                  })}
                </div>
              )}

              {effectiveViewMode === "split" && (
                <div className="kdoc-diff-split-view" data-diff-split-view="">
                  <div className="kdoc-diff-split-header">
                    <div className="kdoc-diff-split-col-title">
                      {left.label}
                    </div>
                    <div className="kdoc-diff-split-col-title">
                      {right.label}
                    </div>
                  </div>
                  <div className="kdoc-diff-split-grid">
                    {diffResult.segments.map((seg) => {
                      if (
                        seg.kind === "collapsed" &&
                        !expandedContextGroups.has(seg.id)
                      ) {
                        return (
                          <div
                            key={seg.id}
                            className="kdoc-diff-context-fold kdoc-diff-split-fold-span"
                            data-diff-collapse-group={seg.id}
                          >
                            <Button
                              variant="ghost"
                              size="xs"
                              className="kdoc-diff-context-fold-btn h-auto w-full py-1.5"
                              data-diff-expand-context={seg.id}
                              onClick={() => expandContextGroup(seg.id)}
                            >
                              ↕ 展开中间 {seg.count} 个未变更块
                            </Button>
                          </div>
                        );
                      }
                      const blocksToRender =
                        seg.kind === "collapsed" ? seg.blocks : [seg.block];
                      return blocksToRender.map((block) => (
                        <SplitBlockRow
                          key={block.anchorId}
                          block={block}
                          isFocused={focusedAnchorId === block.anchorId}
                          options={renderOptions}
                        />
                      ));
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function UnifiedBlockSlot({
  block,
  isFocused,
  options,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
}) {
  const htmlObj = useMemo(
    () => ({ __html: renderBlockDiffHtml(block, "unified", options) }),
    [block, options],
  );
  return (
    <div
      data-diff-anchor={block.anchorId}
      className={
        isFocused ? "kdoc-diff-slot is-diff-focused" : "kdoc-diff-slot"
      }
      dangerouslySetInnerHTML={htmlObj}
    />
  );
}

function SplitBlockRow({
  block,
  isFocused,
  options,
}: {
  block: KdocBlockDiff;
  isFocused: boolean;
  options: KdocDiffRenderOptions;
}) {
  const leftHtml = useMemo(() => {
    const html = renderSplitSideBlockHtml(block, "left", options);
    return html === null ? null : { __html: html };
  }, [block, options]);
  const rightHtml = useMemo(() => {
    const html = renderSplitSideBlockHtml(block, "right", options);
    return html === null ? null : { __html: html };
  }, [block, options]);

  return (
    <div
      data-diff-anchor={block.anchorId}
      className={
        isFocused
          ? "kdoc-diff-split-row is-diff-focused"
          : "kdoc-diff-split-row"
      }
    >
      {leftHtml ? (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-left"
          dangerouslySetInnerHTML={leftHtml}
        />
      ) : (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-empty"
          aria-label="此版本无该块"
        >
          <span>此版本无该块</span>
        </div>
      )}
      {rightHtml ? (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-right"
          dangerouslySetInnerHTML={rightHtml}
        />
      ) : (
        <div
          className="kdoc-diff-split-cell kdoc-diff-split-empty"
          aria-label="此版本无该块"
        >
          <span>此版本无该块</span>
        </div>
      )}
    </div>
  );
}
