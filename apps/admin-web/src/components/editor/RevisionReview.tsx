import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTitle,
  Textarea,
} from "@docfabric/ui";
import type {
  EditorService,
  EditorSnapshot,
  Revision,
} from "../../services/editorService.ts";
import {
  HttpEditorService,
  EditorError,
} from "../../services/editorService.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import {
  inlineTextDiff,
  prepareKdocPreview,
  type InlineHighlightTarget,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-editor/react";
import {
  AsyncState,
  CopyableId,
  FormField,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  fullTextBlockVMs,
  parseReviewViewParam,
  type ReviewViewMode,
} from "./revisionFullText.ts";
import {
  FixtureAssetService,
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  FixtureSnippetService,
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";
import type { KDocNode } from "@docfabric/kdoc-renderer";
import { createPreviewHost } from "../../editor/previewHost.ts";
import {
  isZenModeShortcut,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";
import "@docfabric/kdoc-editor/styles.css";

export interface DraftComparisonTarget {
  title: string;
  audience: Revision["audience"];
  body: Revision["body"];
  workingCopyVersion?: string;
  dirty?: boolean;
}

export interface RevisionReviewProps {
  projectId: string;
  documentId: string;
  locale?: string;
  targetMode?: "revision" | "draft";
  targetRevisionNumber?: number;
  baseRevisionNumber?: number | null;
  currentDraft?: DraftComparisonTarget;
  service?: EditorService;
  assetService?: AssetService;
  snippetService?: SnippetService;
  demo?: boolean;
  scenario?: string;
  initialView?: ReviewViewMode;
  highlightBlockId?: string | null;
  /** P8-T008: inline target context; block_link marks are matchable in the
   * rendered preview (`a[href="#targetId"]`), documentRef cards are not
   * (the card DOM carries only the node's own id) and fall back to block. */
  highlightInlineTarget?: InlineHighlightTarget | null;
  leftHeaderSlot?: React.ReactNode;
  onBack?: (info?: { editorialMutated?: boolean }) => void;
}

/** 将 KDoc 正文转换为 KdocDiffView 所需的 Tiptap JSONContent 块列表。 */
function kdocBodyToTiptapBlocks(
  body: Revision["body"] | null | undefined,
): JSONContent[] {
  if (!body) return [];
  const converted = kdocToTiptap(body);
  if (converted.ok) {
    return (converted.value.content ?? []) as JSONContent[];
  }
  return Array.isArray(body.content)
    ? (body.content as unknown as JSONContent[])
    : [];
}

/** 在 H1 区域渲染带色觉双通道标记（删除线 + 下划线）的标题内联 Diff。 */
function renderInlineTitleContent(
  baseTitle: string | null,
  targetTitle: string,
): React.ReactNode {
  if (baseTitle === null || baseTitle === targetTitle) {
    return <>《{targetTitle}》</>;
  }
  const spans = inlineTextDiff(baseTitle, targetTitle);
  if (!spans) {
    return (
      <>
        《<del className="kdoc-diff-del">{baseTitle}</del>{" "}
        <ins className="kdoc-diff-ins">{targetTitle}</ins>》
      </>
    );
  }
  return (
    <>
      《
      {spans.map((span, idx) => {
        if (span.kind === "removed") {
          return (
            <del key={idx} className="kdoc-diff-del">
              {span.text}
            </del>
          );
        }
        if (span.kind === "added") {
          return (
            <ins key={idx} className="kdoc-diff-ins">
              {span.text}
            </ins>
          );
        }
        return <React.Fragment key={idx}>{span.text}</React.Fragment>;
      })}
      》
    </>
  );
}

export const RevisionReview: React.FC<RevisionReviewProps> = ({
  projectId,
  documentId,
  locale = "zh-CN",
  targetMode = "revision",
  targetRevisionNumber,
  baseRevisionNumber,
  currentDraft,
  service: customService,
  assetService: customAssetService,
  snippetService: customSnippetService,
  demo = false,
  scenario = "",
  initialView,
  highlightBlockId,
  highlightInlineTarget,
  leftHeaderSlot,
  onBack,
}) => {
  const service = useMemo(() => {
    if (customService) return customService;
    if (demo) return new FixtureEditorService(scenario);
    return new HttpEditorService(DEFAULT_API_BASE_URL, "");
  }, [customService, demo, scenario]);

  const assetService = useMemo<AssetService>(() => {
    if (customAssetService) return customAssetService;
    if (demo) return new FixtureAssetService();
    return new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS);
  }, [customAssetService, demo]);

  // P2-T034 / P2-T101：修订差异与全文视图共用同一资源解析上下文，展开图片、附件、片段与文档标题。
  const snippetService = useMemo<SnippetService>(() => {
    if (customSnippetService) return customSnippetService;
    if (demo) return new FixtureSnippetService();
    return new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS);
  }, [customSnippetService, demo]);

  const previewHost = useMemo(
    () =>
      createPreviewHost({
        locale,
        projectId,
        assetService,
        editorService: service,
        snippetService,
      }),
    [assetService, locale, projectId, service, snippetService],
  );

  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;

  const zenModeRef = useRef(zenMode);
  zenModeRef.current = zenMode;
  const setZenModeRef = useRef(setZenMode);
  setZenModeRef.current = setZenMode;

  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const reviewDrawerTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!zenMode) {
      setReviewDrawerOpen(false);
    }
  }, [zenMode]);

  // 复用 LayoutPreferenceProvider.zenMode 的 Cmd/Ctrl + Shift + F 全屏对比快捷键，离开自动复位。
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isZenModeShortcut(event)) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], dialog[open]',
        )
      ) {
        return;
      }
      event.preventDefault();
      setZenModeRef.current(!zenModeRef.current);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      setZenModeRef.current(false);
    };
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const [snapshot, setSnapshot] = useState<EditorSnapshot | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [activeTargetMode, setActiveTargetMode] = useState<
    "revision" | "draft"
  >(targetMode === "draft" ? "draft" : "revision");
  const [targetRev, setTargetRev] = useState<Revision | null>(null);
  const [baseRev, setBaseRev] = useState<Revision | null>(null);
  const [switchError, setSwitchError] = useState("");
  const editorialMutatedRef = useRef(false);

  // Inspector actions (preserved across zenMode & Sheet drawer transitions)
  const [comment, setComment] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [busy, setBusy] = useState(false);

  // P2-T022 / P2-T101: 四态视图切换（融合 / 并排 / 源码 / 只读全文），
  // 由 mode=review&view=full 深链初始化，局部切换不重拉数据。
  const [diffViewMode, setDiffViewMode] = useState<string>(() =>
    parseReviewViewParam(initialView) === "full" ? "full" : "unified",
  );

  useEffect(() => {
    if (!initialView) return;
    setDiffViewMode((prev) => {
      const next = parseReviewViewParam(initialView);
      if (next === "full") return "full";
      return prev === "full" ? "unified" : prev;
    });
  }, [initialView]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCause(null);
    try {
      const snap = await service.load(documentId, locale, projectId);
      setSnapshot(snap);

      const revList = await service.history(documentId, locale);
      setRevisions(revList);
      setSwitchError("");

      if (targetMode === "draft") {
        setActiveTargetMode("draft");
        setTargetRev(null);

        let baseNum = baseRevisionNumber;
        if (baseNum === undefined) {
          if (snap.editorial.value.approvedRevision !== null) {
            baseNum = snap.editorial.value.approvedRevision;
          } else if (revList.length > 0) {
            baseNum = [...revList].sort((a, b) => b.revision - a.revision)[0]
              .revision;
          } else {
            baseNum = null;
          }
        }

        let base: Revision | null = null;
        if (baseNum !== null && baseNum !== undefined) {
          base = revList.find((r) => r.revision === baseNum) ?? null;
          if (!base) {
            base = await service.getRevision(documentId, locale, baseNum);
          }
        }
        setBaseRev(base);
      } else {
        setActiveTargetMode("revision");

        // Determine target revision
        let targetNum = targetRevisionNumber;
        if (targetNum === undefined) {
          if (snap.editorial.value.reviewRevision !== null) {
            targetNum = snap.editorial.value.reviewRevision;
          } else if (snap.editorial.value.approvedRevision !== null) {
            targetNum = snap.editorial.value.approvedRevision;
          } else if (revList.length > 0) {
            targetNum = revList[revList.length - 1].revision;
          }
        }

        let target = targetNum
          ? (revList.find((r) => r.revision === targetNum) ?? null)
          : null;
        if (!target && targetNum) {
          target = await service.getRevision(documentId, locale, targetNum);
        }
        setTargetRev(target);

        // Determine base revision
        let baseNum = baseRevisionNumber;
        if (baseNum === undefined) {
          if (
            snap.editorial.value.approvedRevision !== null &&
            snap.editorial.value.approvedRevision !== targetNum
          ) {
            baseNum = snap.editorial.value.approvedRevision;
          } else if (target) {
            const idx = revList.findIndex(
              (r) => r.revision === target!.revision,
            );
            if (idx > 0) {
              baseNum = revList[idx - 1].revision;
            } else {
              baseNum = null;
            }
          } else {
            baseNum = null;
          }
        }

        let base: Revision | null = null;
        if (baseNum !== null && baseNum !== undefined) {
          base = revList.find((r) => r.revision === baseNum) ?? null;
          if (!base) {
            base = await service.getRevision(documentId, locale, baseNum);
          }
        }
        setBaseRev(base);
      }
    } catch (err: unknown) {
      setErrorCause(err);
      if (err instanceof EditorError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("加载修订审阅数据失败");
      }
    } finally {
      setLoading(false);
    }
  }, [
    service,
    documentId,
    locale,
    projectId,
    targetMode,
    targetRevisionNumber,
    baseRevisionNumber,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const effectiveDraft = useMemo<DraftComparisonTarget | null>(() => {
    if (currentDraft) return currentDraft;
    const d = snapshot?.draft.value;
    if (!d) return null;
    return {
      title: d.title,
      audience: d.audience,
      body: d.body,
      workingCopyVersion: d.workingCopyVersion,
      dirty: false,
    };
  }, [currentDraft, snapshot]);

  const isDraftTarget = activeTargetMode === "draft" && effectiveDraft !== null;
  const activeTargetBody = isDraftTarget
    ? effectiveDraft.body
    : targetRev?.body;

  const baseBlocks = useMemo(
    () => kdocBodyToTiptapBlocks(baseRev?.body),
    [baseRev],
  );
  const targetBlocks = useMemo(
    () => kdocBodyToTiptapBlocks(activeTargetBody),
    [activeTargetBody],
  );

  // P2-T022: 只读全文视图精确映射当前目标正文块（不可变 Revision 或当前草稿）
  const fullBlocks = useMemo(
    () =>
      fullTextBlockVMs(
        activeTargetBody
          ? ({ body: activeTargetBody } as Pick<Revision, "body"> as Revision)
          : null,
      ),
    [activeTargetBody],
  );

  const [fullPreview, setFullPreview] = useState<{
    html: string;
    release: () => void;
  } | null>(null);
  const [fullPreviewError, setFullPreviewError] = useState("");
  const fullBody = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!highlightBlockId || !fullPreview || diffViewMode !== "full") return;
    const target = fullBody.current?.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(highlightBlockId)}"]`,
    );
    if (!target) return;
    for (
      let node = target.parentElement;
      node && node !== fullBody.current;
      node = node.parentElement
    ) {
      if (node instanceof HTMLDetailsElement) node.open = true;
    }
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
    target.classList.add("block-highlight");
    let inlined: Element[] = [];
    if (highlightInlineTarget?.referenceType === "block_link") {
      inlined = [
        ...target.querySelectorAll(
          `a[href="#${CSS.escape(highlightInlineTarget.targetId)}"]`,
        ),
      ];
      for (const el of inlined) el.classList.add("block-inline-highlight");
    }
    return () => {
      target.classList.remove("block-highlight");
      for (const el of inlined) el.classList.remove("block-inline-highlight");
    };
  }, [fullPreview, highlightBlockId, highlightInlineTarget, diffViewMode]);

  useEffect(() => {
    if (!activeTargetBody) {
      setFullPreview(null);
      setFullPreviewError("");
      return;
    }
    let canceled = false;
    let release: (() => void) | null = null;
    setFullPreview(null);
    setFullPreviewError("");
    prepareKdocPreview(activeTargetBody.content as KDocNode[], previewHost)
      .then((prepared) => {
        if (canceled) {
          prepared.release();
          return;
        }
        release = prepared.release;
        setFullPreview(prepared);
      })
      .catch((err: unknown) => {
        if (!canceled) {
          setFullPreviewError(
            err instanceof Error ? err.message : "全文预览准备失败",
          );
        }
      });
    return () => {
      canceled = true;
      release?.();
    };
  }, [activeTargetBody, previewHost]);

  const ancestorBreadcrumb = useMemo(() => {
    const ancestors = snapshot?.document?.ancestorPath ?? [];
    if (ancestors.length === 0) return null;
    return ancestors.map((a) => a.title).join(" / ");
  }, [snapshot]);

  const editorial = snapshot?.editorial.value;
  const canApprove =
    !isDraftTarget &&
    !snapshot?.frozen &&
    snapshot?.actions.includes("approve") &&
    editorial?.editorialState === "in_review" &&
    targetRev?.revision === editorial?.reviewRevision;

  const handleApprove = async () => {
    if (isDraftTarget || !snapshot || !targetRev || busy) return;
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      const ed = snapshot.editorial.value;
      const key = crypto.randomUUID();
      const updated = await service.decide(
        documentId,
        locale,
        {
          action: "approve",
          revision: targetRev.revision,
          expectedApprovedRevision: ed.approvedRevision,
          ...(comment.trim() ? { reason: comment.trim() } : {}),
        },
        snapshot.editorial.etag,
        key,
      );
      setSnapshot({
        ...snapshot,
        editorial: updated,
      });
      editorialMutatedRef.current = true;
      setActionSuccess(
        `已批准不可变修订 #${targetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上发布版本继续使用其原快照。`,
      );
    } catch (err: unknown) {
      if (
        err instanceof EditorError &&
        (err.status === 409 || err.status === 412)
      ) {
        setActionError(
          "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。",
        );
      } else if (err instanceof EditorError && err.status === 403) {
        setActionError(
          "无权执行批准操作（403 禁止访问）；您的审校批注已保留。",
        );
      } else if (err instanceof Error) {
        setActionError(`${err.message}；您的审校批注已保留。`);
      } else {
        setActionError("批准失败，本地输入已保留。");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReturn = async () => {
    if (isDraftTarget || !snapshot || !targetRev || busy) return;
    if (!comment || !comment.trim()) {
      setActionError("退回修改必须填写退回理由 / 审校批注。");
      return;
    }
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      const ed = snapshot.editorial.value;
      const key = crypto.randomUUID();
      const updated = await service.decide(
        documentId,
        locale,
        {
          action: "return",
          revision: targetRev.revision,
          expectedApprovedRevision: ed.approvedRevision,
          reason: comment.trim(),
        },
        snapshot.editorial.etag,
        key,
      );
      setSnapshot({
        ...snapshot,
        editorial: updated,
      });
      editorialMutatedRef.current = true;
      setActionSuccess(
        `已退回修订 #${targetRev.revision} 至草稿状态，历史已批准基准保持不变。`,
      );
    } catch (err: unknown) {
      if (
        err instanceof EditorError &&
        (err.status === 409 || err.status === 412)
      ) {
        setActionError(
          "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。",
        );
      } else if (err instanceof EditorError && err.status === 403) {
        setActionError(
          "无权执行退回操作（403 禁止访问）；您的审校批注已保留。",
        );
      } else if (err instanceof Error) {
        setActionError(`${err.message}；您的审校批注已保留。`);
      } else {
        setActionError("退回失败，本地输入已保留。");
      }
    } finally {
      setBusy(false);
    }
  };

  const resolveRevisionByNumber = useCallback(
    async (revNum: number): Promise<Revision | null> => {
      const cached = revisions.find((r) => r.revision === revNum) ?? null;
      if (cached) return cached;
      return service.getRevision(documentId, locale, revNum);
    },
    [documentId, locale, revisions, service],
  );

  const handleSelectTargetRevision = useCallback(
    async (nextValue: string) => {
      setSwitchError("");
      setActionError("");
      setActionSuccess("");
      if (nextValue === "__draft__") {
        setActiveTargetMode("draft");
        setTargetRev(null);
        if (!baseRev) {
          const approvedNum =
            snapshot?.editorial.value.approvedRevision ?? null;
          const fallbackNum =
            approvedNum ??
            (revisions.length > 0
              ? [...revisions].sort((a, b) => b.revision - a.revision)[0]
                  .revision
              : null);
          if (fallbackNum !== null) {
            try {
              const nextBase = await resolveRevisionByNumber(fallbackNum);
              setBaseRev(nextBase);
            } catch (err: unknown) {
              setSwitchError(
                err instanceof Error ? err.message : "切换对比基准失败",
              );
            }
          }
        }
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      try {
        const nextTarget = await resolveRevisionByNumber(nextNum);
        if (!nextTarget) return;
        setActiveTargetMode("revision");
        setTargetRev(nextTarget);
        const approvedNum = snapshot?.editorial.value.approvedRevision ?? null;
        let nextBaseNum: number | null = null;
        if (approvedNum !== null && approvedNum !== nextNum) {
          nextBaseNum = approvedNum;
        } else {
          const idx = revisions.findIndex((r) => r.revision === nextNum);
          if (idx > 0) nextBaseNum = revisions[idx - 1].revision;
        }
        const nextBase =
          nextBaseNum !== null
            ? await resolveRevisionByNumber(nextBaseNum)
            : null;
        setBaseRev(nextBase);
      } catch (err: unknown) {
        setSwitchError(err instanceof Error ? err.message : "切换修订失败");
      }
    },
    [baseRev, resolveRevisionByNumber, revisions, snapshot],
  );

  const handleSelectBaseRevision = useCallback(
    async (nextValue: string) => {
      setSwitchError("");
      if (nextValue === "__initial__") {
        setBaseRev(null);
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      try {
        const nextBase = await resolveRevisionByNumber(nextNum);
        setBaseRev(nextBase);
      } catch (err: unknown) {
        setSwitchError(err instanceof Error ? err.message : "切换对比基准失败");
      }
    },
    [resolveRevisionByNumber],
  );

  if (loading) {
    return (
      <main className="editor-workspace console-palette flex-1 flex flex-col min-w-0 bg-background">
        {leftHeaderSlot && (
          <div className="editor-actionbar">{leftHeaderSlot}</div>
        )}
        <AsyncState
          state="loading"
          variant="page"
          loadingLabel="正在加载修订审阅与差异…"
        />
      </main>
    );
  }

  if (error || !snapshot) {
    return (
      <main className="editor-workspace console-palette flex-1 flex flex-col min-w-0 bg-background">
        {leftHeaderSlot && (
          <div className="editor-actionbar">{leftHeaderSlot}</div>
        )}
        <AsyncState
          variant="page"
          error={{ message: error ?? "未找到文档上下文", err: errorCause }}
          title="加载审阅失败"
          primaryAction={{ label: "重试", onClick: () => void loadData() }}
          secondaryAction={
            onBack
              ? {
                  label: "← 返回文档",
                  onClick: () =>
                    onBack({ editorialMutated: editorialMutatedRef.current }),
                }
              : undefined
          }
        />
      </main>
    );
  }

  const doc = snapshot.document;
  const targetTitle =
    (isDraftTarget ? effectiveDraft.title : targetRev?.title) ||
    doc.variants.find((v) => v.locale === locale)?.title ||
    "未命名文档";
  const baseTitle = baseRev ? (baseRev.title ?? "") : null;
  const titleChanged =
    baseRev !== null && baseTitle !== null && baseTitle !== targetTitle;

  const baseAudience = baseRev?.audience ?? null;
  const targetAudience = isDraftTarget
    ? effectiveDraft.audience
    : (targetRev?.audience ?? null);
  const audienceChanged =
    baseRev !== null &&
    baseAudience !== null &&
    targetAudience !== null &&
    baseAudience !== targetAudience;

  const isPendingReview = editorial?.editorialState === "in_review";
  const isApproved = editorial?.editorialState === "approved";
  const isArchived =
    snapshot.frozen || editorial?.editorialState === "archived";
  const viewingPendingTarget =
    !isDraftTarget &&
    isPendingReview &&
    targetRev?.revision === editorial?.reviewRevision;
  const baseCandidates = revisions.filter(
    (r) => isDraftTarget || !targetRev || r.revision !== targetRev.revision,
  );
  // The submit decision is the only record of who froze this exact revision
  // and when. Revisions themselves carry no actor or timestamp.
  const submitDecision =
    !isDraftTarget && targetRev && editorial
      ? ([...editorial.decisions]
          .reverse()
          .find(
            (d) => d.action === "submit" && d.revision === targetRev.revision,
          ) ?? null)
      : null;

  const renderFullTextContent = () => (
    <div className="space-y-4">
      <div className="text-xs text-muted-foreground pb-3 border-b border-border break-all">
        {isDraftTarget ? (
          <>
            当前编辑文档 · 工作副本:{" "}
            <span className="font-mono">
              {effectiveDraft.workingCopyVersion ?? "本地未保存"}
            </span>{" "}
            · 语言: {locale} · 共 {fullBlocks.length} 个内容块
          </>
        ) : (
          <>
            不可变快照 · 修订 #{targetRev?.revision ?? "?"} · 来源 WorkingCopy:{" "}
            <span className="font-mono">
              {targetRev?.sourceWorkingCopyVersion ?? "未知"}
            </span>{" "}
            · 语言: {locale} · 共 {fullBlocks.length} 个内容块
          </>
        )}
      </div>

      {fullBlocks.length === 0 ? (
        <div className="p-6 text-center text-muted-foreground text-xs bg-muted/30 rounded-lg border border-dashed border-border">
          {isDraftTarget ? "当前编辑文档没有内容块。" : "该修订没有内容块。"}
        </div>
      ) : (
        <Card className="p-6 sm:p-10 shadow-xs">
          <CardContent className="p-0">
            <div className="space-y-3">
              <h2 className="text-3xl font-bold text-foreground tracking-tight break-words">
                {targetTitle}
              </h2>
              <p className="text-xs text-muted-foreground font-normal">
                {snapshot?.spaceName ?? "知识空间"}
                {ancestorBreadcrumb ? ` / ${ancestorBreadcrumb}` : ""}
              </p>
              <div className="border-b border-border mt-4" />
            </div>

            <div className="mt-8">
              {fullPreviewError ? (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>
                    全文预览准备失败：{fullPreviewError}
                  </AlertDescription>
                </Alert>
              ) : fullPreview ? (
                <div
                  ref={fullBody}
                  className="kdoc-body select-text"
                  dangerouslySetInnerHTML={{
                    __html: fullPreview.html,
                  }}
                />
              ) : (
                <AsyncState
                  state="loading"
                  variant="compact"
                  loadingLabel="正在准备全文…"
                />
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );

  const renderInspectorContent = () => (
    <div className="space-y-4 p-4 sm:p-5">
      {/* Top Section: 审校处置决定 or 草稿对比说明 */}
      {isDraftTarget ? (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon
                name="compare_arrows"
                size={18}
                className="text-primary"
              />
              草稿对比与提审说明
            </span>
          }
          actions={
            <StatusBadge tone={effectiveDraft.dirty ? "warning" : "accent"}>
              {effectiveDraft.dirty ? "未保存修改" : "工作副本"}
            </StatusBadge>
          }
        >
          <div className="space-y-3">
            <p className="rounded-lg border border-border bg-muted/50 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
              当前对比目标为正在编辑的可变工作副本，而非已冻结的不可变修订，因此不能在此直接批准或退回。如需将这些修改提交审核，请返回文档编辑器点击「提交审核」。
            </p>
            {onBack && (
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() =>
                  onBack({ editorialMutated: editorialMutatedRef.current })
                }
                className="w-full"
              >
                <ConsoleIcon name="edit" size={16} />
                返回文档继续编辑
              </Button>
            )}
          </div>
        </Section>
      ) : (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon
                name="fact_check"
                size={18}
                className="text-primary"
              />
              审校处置决定
            </span>
          }
          actions={
            <StatusBadge
              tone={
                isPendingReview ? "warning" : isApproved ? "success" : "neutral"
              }
            >
              {isPendingReview
                ? "待裁定"
                : isApproved
                  ? "已批准"
                  : isArchived
                    ? "已冻结"
                    : "草稿"}
            </StatusBadge>
          }
        >
          <div className="space-y-3">
            {actionSuccess && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {actionSuccess}
                </AlertDescription>
              </Alert>
            )}
            {actionError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}

            <FormField
              id="review-reason-input"
              label="审校批注与处置说明"
              disabled={busy || isArchived}
            >
              <Textarea
                id="review-reason-input"
                rows={4}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                disabled={busy || isArchived}
                placeholder="在此输入给提交人的审核意见；退回修改必须填写退回理由..."
                className="resize-none text-xs leading-relaxed"
              />
            </FormField>

            <div className="space-y-2">
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={handleApprove}
                disabled={!canApprove || busy}
                className="w-full"
              >
                <ConsoleIcon name="check_circle" size={16} />
                批准此修订
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReturn}
                disabled={!canApprove || busy}
                className="w-full text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              >
                <ConsoleIcon name="keyboard_return" size={16} />
                退回修改
              </Button>
            </div>

            {!canApprove && (
              <p className="text-[11px] leading-snug text-muted-foreground">
                {!snapshot.actions.includes("approve")
                  ? "当前账号无审校批准权限 (仅支持查看)。"
                  : isPendingReview && !viewingPendingTarget
                    ? `当前查看修订 #${targetRev?.revision ?? "?"} 非待审目标修订 #${editorial?.reviewRevision ?? "?"}，切换回待审修订后才可裁定。`
                    : !isPendingReview
                      ? "当前修订非待审状态，无法提交审校决定。"
                      : "只读模式。"}
              </p>
            )}

            <p className="rounded-lg border border-border bg-muted/50 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
              批准只让本修订成为后续快照与构建可选取的候选，不直接发布。退回必须填写理由并保留最后批准的基准修订。
            </p>
          </div>
        </Section>
      )}

      {/* Middle Section: 修订属性与上下文 (Metadata) */}
      <Section
        headingLevel="h3"
        title={
          <span className="flex items-center gap-1.5 text-sm">
            <ConsoleIcon name="assignment" size={18} className="text-primary" />
            {isDraftTarget ? "对比上下文与属性" : "修订属性与上下文"}
          </span>
        }
      >
        <dl className="space-y-2 text-xs">
          <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
            <dt className="text-muted-foreground shrink-0">
              {isDraftTarget ? "对比目标" : "审校修订"}
            </dt>
            <dd className="text-right font-mono font-semibold text-primary">
              {isDraftTarget
                ? `当前编辑文档 (基于 #${baseRev?.revision ?? "初始"})`
                : `修订 #${targetRev?.revision ?? "?"} (基于 #${baseRev?.revision ?? "初始"})`}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
            <dt className="text-muted-foreground shrink-0">
              {isDraftTarget ? "当前工作副本" : "来源工作副本"}
            </dt>
            <dd className="break-all text-right font-mono text-[11px] leading-relaxed text-foreground">
              {isDraftTarget
                ? (effectiveDraft.workingCopyVersion ?? "本地未保存")
                : (targetRev?.sourceWorkingCopyVersion ?? "未知")}
            </dd>
          </div>
          {isDraftTarget && (
            <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
              <dt className="text-muted-foreground shrink-0">当前批准指针</dt>
              <dd className="text-right font-mono text-foreground">
                {editorial?.approvedRevision !== null &&
                editorial?.approvedRevision !== undefined
                  ? `修订 #${editorial.approvedRevision}`
                  : "无 (尚未批准)"}
              </dd>
            </div>
          )}
          {submitDecision && (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                <dt className="text-muted-foreground shrink-0">提交人</dt>
                <dd className="text-right font-medium text-foreground">
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <span>
                      {submitDecision.actorDisplayName ?? "已移除成员"}
                    </span>
                    <CopyableId
                      value={submitDecision.actorId}
                      label="提交人 ID"
                      truncate={{ head: 8, tail: 4 }}
                    />
                  </div>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                <dt className="text-muted-foreground shrink-0">提交时间</dt>
                <dd className="text-right text-foreground">
                  {new Date(submitDecision.createdAt).toLocaleString("zh-CN")}
                </dd>
              </div>
            </>
          )}
          <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
            <dt className="text-muted-foreground shrink-0">归属空间 (Space)</dt>
            <dd className="text-right font-medium text-foreground">
              {snapshot.spaceName}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
            <dt className="text-muted-foreground shrink-0">所在位置</dt>
            <dd className="text-right text-foreground">
              {doc.ancestorPath?.length
                ? doc.ancestorPath.map((a) => a.title).join(" / ")
                : "空间根目录"}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-3">
            <dt className="text-muted-foreground shrink-0">受众分类</dt>
            <dd className="flex flex-wrap justify-end gap-1">
              {audienceChanged ? (
                <Badge variant="warning">
                  {baseAudience} → {targetAudience}
                </Badge>
              ) : (
                <Badge variant="outline">{targetAudience ?? "Customer"}</Badge>
              )}
            </dd>
          </div>
        </dl>
        <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
          受众分类只用于内容筛选，不构成站点鉴权；公开站点包含非 Public
          分类时仍由发布前的风险确认拦截。
        </p>
      </Section>

      {/* Decision History */}
      {editorial && editorial.decisions.length > 0 && (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon name="history" size={18} className="text-primary" />
              历史审核记录 ({editorial.decisions.length})
            </span>
          }
        >
          <ol
            tabIndex={0}
            aria-label="历史审核记录列表"
            className="max-h-52 space-y-1.5 overflow-y-auto focus-visible:outline-2 focus-visible:outline-ring rounded-md"
          >
            {editorial.decisions.map((d) => (
              <li
                key={d.sequence}
                className="rounded-lg border border-border bg-muted/40 p-2 text-[11px]"
              >
                <div className="flex justify-between gap-2 font-medium text-foreground">
                  <span>
                    #{d.sequence} ·{" "}
                    {d.action === "approve"
                      ? "批准"
                      : d.action === "return"
                        ? "退回"
                        : d.action === "submit"
                          ? "提审"
                          : "归档"}{" "}
                    {d.revision !== null ? `(r${d.revision})` : ""}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {d.actorDisplayName ?? "已移除成员"}
                  </span>
                </div>
                {d.reason && (
                  <p className="mt-0.5 text-muted-foreground">“{d.reason}”</p>
                )}
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  {new Date(d.createdAt).toLocaleString("zh-CN")}
                </div>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {/* Isolation note: no fabricated site names or revision numbers. */}
      <Section
        headingLevel="h3"
        title={
          <span className="flex items-center gap-1.5 text-sm">
            <ConsoleIcon
              name="share_location"
              size={18}
              className="text-primary"
            />
            审阅与发布隔离
          </span>
        }
        actions={
          <span className="text-[11px] font-medium text-muted-foreground">
            状态锁定
          </span>
        }
      >
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          本次审核只操作文档的精确修订与审核指针。线上站点继续使用各自
          Publication
          快照内固定的已批准修订；只有重新生成快照、构建并显式激活后，新的批准才会进入线上内容。
        </p>
      </Section>
    </div>
  );

  const editorialStatusBadge = isDraftTarget ? (
    <StatusBadge
      tone={effectiveDraft.dirty ? "warning" : "accent"}
      dot={Boolean(effectiveDraft.dirty)}
    >
      当前编辑文档{effectiveDraft.dirty ? " (未保存)" : " (草稿)"}
    </StatusBadge>
  ) : isPendingReview ? (
    <StatusBadge tone="warning" dot>
      审核中 (待审修订 #
      {editorial?.reviewRevision ?? targetRev?.revision ?? "?"})
    </StatusBadge>
  ) : isApproved ? (
    <StatusBadge tone="success" icon="check_circle">
      已批准 (修订 #{editorial?.approvedRevision ?? targetRev?.revision ?? "?"})
    </StatusBadge>
  ) : isArchived ? (
    <StatusBadge tone="neutral">已归档</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">
      草稿 (修订 #{targetRev?.revision ?? "?"})
    </StatusBadge>
  );

  const audienceBadge = audienceChanged ? (
    <Badge variant="warning" data-testid="revision-audience-diff">
      受众：{baseAudience} → {targetAudience}
    </Badge>
  ) : targetAudience ? (
    <Badge variant="outline" data-testid="revision-audience-badge">
      受众：{targetAudience}
    </Badge>
  ) : null;

  const diffElement = (
    <KdocDiffView
      left={{
        label: baseRev
          ? `基准：修订 #${baseRev.revision}`
          : "初始基线（无上一修订）",
        blocks: baseBlocks,
      }}
      right={{
        label: isDraftTarget
          ? `当前编辑文档${effectiveDraft.dirty ? " (未保存)" : " (草稿)"}`
          : `当前审校：修订 #${targetRev?.revision ?? "?"}`,
        blocks: targetBlocks,
      }}
      defaultViewMode="unified"
      viewMode={diffViewMode}
      onViewModeChange={setDiffViewMode}
      enableSimilarityMatch
      collapseUnchanged
      fullscreenMode="controlled"
      isFullscreen={zenMode}
      onFullscreenChange={setZenMode}
      previewHost={previewHost}
      highlightedBlockId={highlightBlockId}
      emptyCopy={
        isDraftTarget
          ? "当前编辑文档与所选基准修订正文完全一致，无内容块差异。"
          : "两版本正文完全一致，无内容块差异。"
      }
      headerExtraViews={[
        {
          id: "full",
          label: "只读全文",
          render: renderFullTextContent,
        },
      ]}
      className={zenMode ? "flex-1 min-h-0" : undefined}
    />
  );

  return (
    <div
      className="editor-workspace console-palette flex-1 flex flex-col min-w-0 overflow-hidden bg-background text-foreground font-sans"
      data-zen-mode={zenMode ? "true" : undefined}
    >
      {zenMode ? (
        <>
          {/* 真·专注全屏紧凑顶栏：隐藏壳层栏与右栏，保留核心上下文与「审校处置」抽屉触发 */}
          <header
            data-testid="revision-zen-bar"
            className="editor-actionbar z-20 justify-between gap-2 px-4"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge tone="accent" icon="visibility">
                {isDraftTarget ? "当前草稿对比" : "只读对比审校"}
              </StatusBadge>
              <h1
                data-testid={titleChanged ? "revision-title-diff" : undefined}
                aria-label={
                  titleChanged && baseTitle !== null
                    ? `标题从「${baseTitle}」变更为「${targetTitle}」`
                    : undefined
                }
                className="min-w-0 max-w-md truncate text-sm font-semibold tracking-tight text-foreground"
              >
                {renderInlineTitleContent(baseTitle, targetTitle)}
              </h1>
              {editorialStatusBadge}
              {audienceBadge}
              <Badge variant="outline" className="font-mono text-[11px]">
                #{baseRev?.revision ?? "初始"} →{" "}
                {isDraftTarget ? "当前草稿" : `#${targetRev?.revision ?? "?"}`}
              </Badge>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                ref={reviewDrawerTriggerRef}
                type="button"
                variant={reviewDrawerOpen ? "secondary" : "default"}
                size="xs"
                data-testid="revision-review-drawer-toggle"
                aria-expanded={reviewDrawerOpen}
                aria-controls="revision-review-drawer-content"
                onClick={() => setReviewDrawerOpen(true)}
              >
                <ConsoleIcon name="fact_check" size={14} />
                <span>审校处置</span>
                {isPendingReview && (
                  <Badge
                    variant="warning"
                    className="ml-0.5 px-1 py-0 text-[10px]"
                  >
                    待裁定
                  </Badge>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="revision-zen-exit-btn"
                onClick={() => setZenMode(false)}
              >
                <ConsoleIcon name="close" size={14} />
                <span>退出全屏 (Esc)</span>
              </Button>
            </div>
          </header>

          <section
            aria-label="只读对比审校画布"
            className="flex-1 min-h-0 flex flex-col overflow-hidden bg-background p-3 sm:p-4"
          >
            {diffElement}
          </section>

          <Sheet open={reviewDrawerOpen} onOpenChange={setReviewDrawerOpen}>
            <SheetContent
              id="revision-review-drawer-content"
              side="right"
              showCloseButton={false}
              data-testid="revision-review-drawer"
              aria-describedby={undefined}
              className="console-palette w-[min(420px,100vw)] sm:max-w-[420px] overflow-y-auto p-0 gap-0"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                reviewDrawerTriggerRef.current?.focus({ preventScroll: true });
              }}
            >
              <header className="sticky top-0 z-10 flex min-h-12 items-center justify-between gap-3 border-b border-border bg-card px-4 py-2">
                <SheetTitle className="text-sm font-semibold">
                  审校处置与属性检查器
                </SheetTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭审校处置抽屉"
                  data-testid="revision-review-drawer-close"
                  onClick={() => setReviewDrawerOpen(false)}
                >
                  <ConsoleIcon name="close" size={16} />
                </Button>
              </header>
              {renderInspectorContent()}
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <>
          {/* 1. Subheader / Revision Context Bar */}
          <header className="z-20 flex flex-shrink-0 flex-col gap-3 border-b border-border bg-card px-4 py-3 text-card-foreground sm:px-6">
            {/* Top Breadcrumb */}
            <div className="flex items-center gap-2 min-w-0">
              {leftHeaderSlot && (
                <>
                  {leftHeaderSlot}
                  <span
                    className="h-4 w-px shrink-0 bg-border"
                    aria-hidden="true"
                  />
                </>
              )}
              <nav
                aria-label="审阅面包屑导航"
                className="flex items-center gap-1.5 min-w-0 text-xs font-medium text-muted-foreground"
              >
                <span className="shrink-0">内容</span>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onBack?.({ editorialMutated: editorialMutatedRef.current })
                  }
                  className="shrink-0 transition-colors hover:text-primary"
                >
                  文档
                </button>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <span className="max-w-sm truncate font-semibold text-foreground">
                  《{targetTitle}》
                </span>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <Badge variant="secondary" className="shrink-0">
                  {isDraftTarget
                    ? "草稿差异对比"
                    : `修订审校 (#${targetRev?.revision ?? editorial?.reviewRevision ?? "?"})`}
                </Badge>
              </nav>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onBack?.({ editorialMutated: editorialMutatedRef.current })
                  }
                >
                  <ConsoleIcon name="arrow_back" size={14} />
                  <span>返回文档</span>
                </Button>

                <div className="hidden h-5 w-px bg-border sm:block" />

                <h1
                  data-testid={titleChanged ? "revision-title-diff" : undefined}
                  aria-label={
                    titleChanged && baseTitle !== null
                      ? `标题从「${baseTitle}」变更为「${targetTitle}」`
                      : undefined
                  }
                  className="max-w-lg break-words text-base font-semibold tracking-tight text-foreground"
                >
                  {renderInlineTitleContent(baseTitle, targetTitle)}
                </h1>

                <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
                  {editorialStatusBadge}

                  <StatusBadge tone="neutral" variant="outline" icon="lock">
                    基准对比：
                    {baseRev
                      ? `修订 #${baseRev.revision}`
                      : "无上一修订 (初始版本)"}
                  </StatusBadge>

                  {audienceBadge}
                </div>
              </div>

              {(revisions.length > 0 || isDraftTarget) && (
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={
                      isDraftTarget
                        ? "__draft__"
                        : targetRev
                          ? String(targetRev.revision)
                          : ""
                    }
                    onValueChange={(value) =>
                      void handleSelectTargetRevision(value)
                    }
                  >
                    <SelectTrigger
                      aria-label="切换对比目标或修订"
                      size="sm"
                      className="w-[200px]"
                    >
                      <SelectValue placeholder="选择对比目标" />
                    </SelectTrigger>
                    <SelectContent>
                      {effectiveDraft && (
                        <SelectItem value="__draft__">
                          当前编辑文档
                          {effectiveDraft.dirty ? " (未保存)" : " (草稿)"}
                        </SelectItem>
                      )}
                      {[...revisions]
                        .sort((a, b) => b.revision - a.revision)
                        .map((rev) => {
                          const tags = [
                            rev.revision === editorial?.reviewRevision
                              ? "待审"
                              : null,
                            rev.revision === editorial?.approvedRevision
                              ? "已批准"
                              : null,
                          ]
                            .filter(Boolean)
                            .join("·");
                          return (
                            <SelectItem
                              key={rev.revision}
                              value={String(rev.revision)}
                            >
                              修订 #{rev.revision}
                              {tags ? ` (${tags})` : ""}
                            </SelectItem>
                          );
                        })}
                    </SelectContent>
                  </Select>

                  <Select
                    value={baseRev ? String(baseRev.revision) : "__initial__"}
                    onValueChange={(value) =>
                      void handleSelectBaseRevision(value)
                    }
                  >
                    <SelectTrigger
                      aria-label="切换对比基准修订"
                      size="sm"
                      className="w-[190px]"
                    >
                      <SelectValue placeholder="对比基准" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__initial__">
                        基准：无上一修订 (初始)
                      </SelectItem>
                      {[...baseCandidates]
                        .sort((a, b) => b.revision - a.revision)
                        .map((rev) => (
                          <SelectItem
                            key={rev.revision}
                            value={String(rev.revision)}
                          >
                            基准：修订 #{rev.revision}
                            {rev.revision === editorial?.approvedRevision
                              ? " (已批准)"
                              : ""}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {switchError && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{switchError}</AlertDescription>
              </Alert>
            )}

            {/* Isolation / Draft Comparison Notice Banner */}
            {isDraftTarget ? (
              <Alert
                variant="info"
                role="region"
                aria-label="草稿对比提示"
                className="py-2"
              >
                <ConsoleIcon name="compare_arrows" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  <span className="font-semibold">草稿对比提示：</span>
                  当前正在将
                  <span className="font-medium">「当前编辑文档」</span>与
                  {baseRev
                    ? `不可变修订 #${baseRev.revision}${baseRev.revision === editorial?.approvedRevision ? "（当前已批准）" : ""}`
                    : "初始空白基线"}
                  进行差异对比。此对比仅用于核对当前修改，不会生成
                  Revision，也不影响线上已激活版本；如需提审，请返回编辑器点击「提交审核」。
                </AlertDescription>
              </Alert>
            ) : (
              <Alert
                variant="warning"
                role="region"
                aria-label="隔离保护提示"
                className="py-2"
              >
                <ConsoleIcon name="shield" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  <span className="font-semibold">隔离保护提示：</span>
                  当前正在查看不可变修订 #
                  {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}。
                  当前线上已激活的发布版本继续固定其自身快照中的已批准修订
                  {baseRev ? `（对比基准修订 #${baseRev.revision}）` : ""}
                  ；修订 #
                  {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}{" "}
                  获得批准后，只成为后续快照与构建可选取的候选，绝不直接改动线上激活版本。
                </AlertDescription>
              </Alert>
            )}
          </header>

          {/* 2. Main Content Layout (Unified KdocDiffView + Right Inspector) */}
          <div className="flex-1 flex flex-col xl:flex-row min-h-0 overflow-y-auto xl:overflow-hidden">
            {/* Left Diff Reader */}
            <section
              aria-label="只读对比审校画布"
              className="w-full min-w-0 shrink-0 xl:shrink xl:flex-1 xl:overflow-y-auto flex flex-col bg-card text-card-foreground border-b xl:border-b-0 xl:border-r border-border"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2 sm:px-6">
                <StatusBadge tone="accent" icon="visibility">
                  {isDraftTarget
                    ? "当前草稿只读对比 (不可行内编辑)"
                    : "只读对比审校模式 (不可行内编辑)"}
                </StatusBadge>
                <span className="text-xs text-muted-foreground break-all">
                  {isDraftTarget ? (
                    <>
                      当前工作副本 · WorkingCopy:{" "}
                      <span className="font-mono">
                        {effectiveDraft.workingCopyVersion ?? "本地未保存"}
                      </span>{" "}
                      · 语言: {locale}
                    </>
                  ) : (
                    <>
                      不可变快照 · 来源 WorkingCopy:{" "}
                      <span className="font-mono">
                        {targetRev?.sourceWorkingCopyVersion ?? "未知"}
                      </span>{" "}
                      · 语言: {locale}
                    </>
                  )}
                </span>
              </div>

              <div className="mx-auto w-full max-w-6xl min-w-0 px-4 py-4 sm:px-6 sm:py-5">
                {diffElement}
              </div>
            </section>

            {/* Right Inspector */}
            <aside
              aria-label="审校处置与属性检查器"
              className="flex w-full min-w-0 flex-shrink-0 flex-col border-t border-border bg-background xl:w-96 xl:overflow-y-auto xl:border-l xl:border-t-0"
            >
              {renderInspectorContent()}
            </aside>
          </div>
        </>
      )}
    </div>
  );
};
