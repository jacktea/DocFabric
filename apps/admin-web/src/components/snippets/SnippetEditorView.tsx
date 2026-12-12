import { randomId } from "../../utils/randomId.ts";
import {
  EditorProperties,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import {
  ContentEditorActionBar,
  ContentEditorPreviewBanner,
} from "../editor/ContentEditorActionBar.tsx";
import { ContentEditorHeader } from "../editor/ContentEditorHeader.tsx";
import {
  ContentReviewWorkbench,
  type ContentReviewRevisionItem,
} from "../editor/ContentReviewWorkbench.tsx";
import { RevisionHistoryModal } from "../editor/RevisionHistoryModal.tsx";
import { RestoreRevisionDialog } from "../editor/RestoreRevisionDialog.tsx";
import { formatRestoreRevisionError } from "../../editor/restoreRevision.ts";
import { ContentConflictDialog } from "../editor/ContentConflictDialog.tsx";
import type { ReviewViewMode } from "../editor/revisionFullText.ts";
import {
  getEditorPageWidthClass,
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../layout/layoutPreferences.tsx";
import { hasRetiredAssetIssue } from "../../services/http.ts";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";
import { ModalDialog } from "../patterns/ModalDialog.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { Alert, AlertDescription } from "@docfabric/ui/components/alert";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  toast,
} from "@docfabric/ui";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { errorStatus } from "../common/listStates.ts";
import {
  KdocEditor,
  type KdocAssetRequest,
  type KdocEditorHandle,
  type KdocEditorVariant,
} from "@docfabric/kdoc-editor";
import { useInlineDocumentLinks } from "../editor/useInlineDocumentLinks.tsx";
import { useDrawingEditorHost } from "../editor/useDrawingEditorHost.tsx";
import {
  createPreviewHost,
  openSnippetInNewTab,
} from "../../editor/previewHost.ts";

import {
  HttpEditorService,
  type EditorService,
  type Tagged,
} from "../../services/editorService.ts";
import {
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  importEditorExternalImage,
  uploadEditorImage,
} from "../../services/adminAssetUpload.ts";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createImageDisplayRef,
  createAttachmentDisplayRef,
  downloadAssetContent,
  insertKinds,
  parseBlockId,
  type AttachmentActions,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import { SnippetPickerModal } from "./SnippetPickerModal.tsx";
import type {
  CoreSnippet,
  CoreSnippetDraft,
  SnippetBody,
  CoreSnippetReference,
  CoreSnippetRevision,
  SnippetDisplayState,
  SnippetService,
} from "../../services/snippetService.ts";
import {
  HttpSnippetService,
  snippetDisplayStateFrom,
  snippetUpgradeState,
} from "../../services/snippetService.ts";
import {
  SnippetBodyPreview,
  snippetBodyToTiptap,
} from "./SnippetBodyPreview.tsx";
import { FIXTURE_DOCUMENTS } from "../../fixtures/mockData.ts";
import { snippetSubmissionState } from "../../utils/editorialSync.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import "@docfabric/kdoc-editor/styles.css";
import { demoServices } from "../../services/demoServices.ts";

const resolveDocumentTitle = (documentId: string): string | null =>
  FIXTURE_DOCUMENTS.find((d) => d.id === documentId)?.title ?? null;

const idempotencyKey = (prefix: string) =>
  `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;

/**
 * ADR-018：每个 Locale 有独立工作副本与批准指针，创建时只开启一个 Locale；
 * 合同没有「新增语言变体」操作，所以已有 Snippet 只能列出实际存在草稿的语言。
 * 显示名由 Intl 动态生成，不再维护 zh-CN/en-US 白名单。
 */
const LOCALE_DISPLAY_NAMES = new Intl.DisplayNames(["zh-CN"], {
  type: "language",
});
const localeLabel = (locale: string) => {
  try {
    const label = LOCALE_DISPLAY_NAMES.of(locale);
    return label && label !== locale ? `${label} (${locale})` : locale;
  } catch {
    return locale;
  }
};

interface SnippetEditorViewProps {
  projectId: string;
  snippetId: string;
  snippetService?: SnippetService;
  /** ?locale= 深链；只在对应语言确有工作副本时生效。 */
  initialLocale?: string;
  /** 项目默认语种；?locale= 缺省时作为工作副本入口。 */
  defaultLocale?: string;
  onBack: () => void;
  onOpenDocument?: (documentId: string) => void;
  /** ?demo=fixture keeps the T010 offline journey; default is real Core. */
  demo?: boolean;
}

/**
 * Snippet 独立编辑器：每个 Locale 独立 WorkingCopy；保存不生成修订；
 * 提交审核把已保存草稿冻结为不可变修订；批准在修订历史中显式选择精确修订。
 */
export const SnippetEditorView: React.FC<SnippetEditorViewProps> = ({
  projectId,
  snippetId,
  snippetService,
  initialLocale,
  defaultLocale,
  onBack,
  onOpenDocument,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      snippetService ??
      (demoMode
        ? demoServices().snippet()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [snippetService, demoMode],
  );
  const [service, setService] = useState<SnippetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;
  const assetService = useMemo<AssetService>(
    () =>
      contractMode
        ? new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)
        : demoServices().asset(),
    [contractMode],
  );
  // 显示期上下文由编辑画布与只读预览共用：预览/历史里的图片与附件同样按
  // 精确素材解析渲染，而不是退回「图片引用不可用」占位。
  const { imageDisplay, attachmentDisplay } = useMemo(
    () => ({
      imageDisplay: createImageDisplayRef(assetService),
      attachmentDisplay: createAttachmentDisplayRef(assetService),
    }),
    [assetService],
  );

  const [locale, setLocale] = useState(
    initialLocale ?? defaultLocale ?? "zh-CN",
  );
  const [snippet, setSnippet] = useState<CoreSnippet | null>(null);
  const [draft, setDraft] = useState<CoreSnippetDraft | null>(null);
  const [draftEtag, setDraftEtag] = useState("");
  const [display, setDisplay] = useState<SnippetDisplayState | null>(null);
  const [revisions, setRevisions] = useState<CoreSnippetRevision[]>([]);
  const [references, setReferences] = useState<CoreSnippetReference[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadErrorStatus, setLoadErrorStatus] = useState<number | undefined>(
    undefined,
  );
  const [notice, setNotice] = useState("");
  const [invalidContent, setInvalidContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [retiredAsset, setRetiredAsset] = useState(false);
  const [saveState, setSaveState] = useState<
    "saved" | "saving" | "error" | "conflict"
  >("saved");
  const [busy, setBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const [fallbackWidthMode, setFallbackWidthMode] =
    useState<EditorWidthMode>("standard");
  const [fallbackEditorVariant, setFallbackEditorVariant] =
    useState<KdocEditorVariant>(() => loadEditorVariantPreference());
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const editorVariant = layoutPrefs
    ? layoutPrefs.editorVariant
    : fallbackEditorVariant;
  const setEditorVariant = useCallback(
    (next: KdocEditorVariant) => {
      if (layoutPrefs) {
        layoutPrefs.setEditorVariant(next);
      } else {
        setFallbackEditorVariant(next);
        saveEditorVariantPreference(next);
      }
    },
    [layoutPrefs],
  );
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!zenMode, false, workspaceRef);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"editor" | "review">("editor");
  const [reviewTargetKind, setReviewTargetKind] = useState<
    "revision" | "draft"
  >("revision");
  const [reviewTargetRev, setReviewTargetRev] =
    useState<CoreSnippetRevision | null>(null);
  const [reviewBaseRev, setReviewBaseRev] =
    useState<CoreSnippetRevision | null>(null);
  const [reviewInitialView, setReviewInitialView] =
    useState<ReviewViewMode>("diff");
  const [reviewActionError, setReviewActionError] = useState("");
  const [reviewActionSuccess, setReviewActionSuccess] = useState("");
  const [reviewSwitchError, setReviewSwitchError] = useState("");
  const reviewMutatedRef = useRef(false);
  const snippetMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const [conflictCompareOpen, setConflictCompareOpen] = useState(false);
  const [conflictServerDraft, setConflictServerDraft] =
    useState<Tagged<CoreSnippetDraft> | null>(null);
  const [conflictComparisonLoading, setConflictComparisonLoading] =
    useState(false);
  const [conflictComparisonError, setConflictComparisonError] = useState("");
  const [pendingNavConfirm, setPendingNavConfirm] = useState<
    { type: "back" } | { type: "locale"; locale: string } | null
  >(null);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] =
    useState<CoreSnippetRevision | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  // Bumped on every server reload so the editor surface remounts from the
  // exact loaded WorkingCopy; autosaves never bump it, keeping cursor/content.
  const [reloadToken, setReloadToken] = useState(0);

  // Local editing body (KDoc), kept separate from the last-saved draft.
  const [body, setBody] = useState<SnippetBody | null>(null);
  const saveTimer = useRef<number | null>(null);
  const bodyRef = useRef<SnippetBody | null>(null);
  bodyRef.current = body;
  // Last body known to match the server WorkingCopy (loaded or saved).
  const savedBodyRef = useRef<string>("");

  const identityTaggedRef = useRef("");

  const kdocRef = useRef<KdocEditorHandle>(null);
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const editorService = useMemo<EditorService>(
    () =>
      contractMode
        ? new HttpEditorService(DEFAULT_API_BASE_URL, "")
        : demoServices().editor(),
    [contractMode],
  );
  const drawingHost = useDrawingEditorHost({
    projectId,
    demo: service.demo,
  });
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  // 块链接深链的定位目标：编辑器滚动到该块并短暂高亮。
  const highlightBlockId = useMemo(
    () => parseBlockId(window.location.hash),
    [snippetId],
  );

  // 语言切换：一次轻量 summary（q=<id>&includeCounts=true）返回实际存在的
  // Locale 集合，替代逐个候选语言盲发 404 探测（P8-T017）。
  const [otherLocales, setOtherLocales] = useState<string[]>([]);
  const probeOtherLocales = useCallback(
    async (except: string, signal?: AbortSignal) => {
      try {
        const summary = await service.getSnippetSummary(
          projectId,
          snippetId,
          signal,
        );
        return (summary?.locales ?? []).filter(
          (candidate) => candidate !== except,
        );
      } catch {
        return [];
      }
    },
    [projectId, service, snippetId],
  );
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void probeOtherLocales(locale, controller.signal).then((found) => {
      if (active) setOtherLocales(found);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [locale, probeOtherLocales]);
  const availableLocales = [locale, ...otherLocales];

  const downloadAttachment = useCallback(
    async (assetId: string) => {
      try {
        await downloadAssetContent(assetService, assetId);
      } catch (err) {
        setNotice(
          err instanceof Error && err.message ? err.message : "附件下载失败",
        );
      }
    },
    [assetService],
  );
  const attachmentActionsRef = useRef<AttachmentActions | null>(null);
  attachmentActionsRef.current = {
    download: (assetId) => void downloadAttachment(assetId),
    replace: (blockId, assetId) =>
      setAssetPickerRequest({
        kind: "attachment",
        mode: "replace",
        blockId,
        assetId,
      }),
  };
  // 复制块链接：拼 Snippet 编辑器深链；引擎负责「已复制」提示，链接经
  // `?blockId=` 回到本编辑器并定位高亮该块。
  const copyBlockLink = useCallback(
    async (blockId: string) => {
      const params = new URLSearchParams({ snippetId, blockId });
      if (demoMode) params.set("demo", "fixture");
      const link = `${window.location.origin}${window.location.pathname}#/projects/${encodeURIComponent(
        projectId,
      )}/snippets?${params.toString()}`;
      await copyTextToClipboard(link);
    },
    [demoMode, projectId, snippetId],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    setLoadErrorStatus(undefined);
    // 404 回退到另一个语言时保持 loading，避免短暂闪出错误页。
    let switchingLocale = false;
    try {
      const identity = await service.getSnippet(snippetId);
      const [draftTagged, revs, refs] = await Promise.all([
        service.getSnippetDraft(snippetId, locale),
        service.listSnippetRevisions(snippetId, locale),
        service.listSnippetReferences(snippetId),
      ]);
      setSnippet(identity.value);
      identityTaggedRef.current = identity.etag;
      setDraft(draftTagged.value);
      setDraftEtag(draftTagged.etag);
      setDisplay(
        snippetDisplayStateFrom(identity.value, draftTagged.value, revs),
      );
      setRevisions(revs);
      setReferences(refs);
      setBody(structuredClone(draftTagged.value.body));
      savedBodyRef.current = JSON.stringify(draftTagged.value.body);
      setDirty(false);
      setRetiredAsset(false);
      setSaveState("saved");
      setConflictCompareOpen(false);
      setConflictServerDraft(null);
      setConflictComparisonError("");
      setReloadToken((t) => t + 1);
    } catch (e) {
      const status = errorStatus(e);
      if (status === 404) {
        // 深链指向的语言没有工作副本时，回退到确实存在的那个语言。
        const [alternative] = await probeOtherLocales(locale);
        if (alternative) {
          switchingLocale = true;
          setLocale(alternative);
          return;
        }
      }
      setLoadErrorStatus(status);
      setError(
        status === 404
          ? `该语言 (${locale}) 尚无工作副本；Snippet 创建时仅开启一个 Locale，其余语言后续开放。`
          : e instanceof Error
            ? e.message
            : "加载失败",
      );
    } finally {
      if (!switchingLocale) setLoading(false);
    }
  }, [locale, probeOtherLocales, service, snippetId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(async (): Promise<CoreSnippetDraft | null> => {
    if (!bodyRef.current) return null;
    const current = draft;
    if (!current) return null;
    setSaveState("saving");
    try {
      const saved = await service.saveSnippetDraft(
        snippetId,
        locale,
        {
          body: structuredClone(bodyRef.current),
          expectedApprovedRevision: current.approvedRevision,
        },
        draftEtag,
      );
      setDraft(saved.value);
      setDraftEtag(saved.etag);
      savedBodyRef.current = JSON.stringify(saved.value.body);
      setRetiredAsset(false);
      setSaveState("saved");
      setDirty(false);
      setConflictCompareOpen(false);
      setConflictServerDraft(null);
      setDisplay(
        snippetDisplayStateFrom(
          snippet ?? { lifecycle: "active" },
          saved.value,
          revisions,
        ),
      );
      return saved.value;
    } catch (e) {
      setRetiredAsset(hasRetiredAssetIssue((e as { body?: unknown }).body));
      const status = (e as { status?: number }).status;
      setSaveState(status === 412 || status === 409 ? "conflict" : "error");
      setNotice(
        status === 412
          ? "草稿已被其他会话更新 (412)；本地输入已保留，请比较后重新加载。"
          : status === 409
            ? "批准基线已变化 (409)；请刷新草稿后继续编辑。"
            : e instanceof Error
              ? e.message
              : "保存失败",
      );
      return null;
    }
  }, [draft, draftEtag, locale, revisions, service, snippet, snippetId]);

  const openConflictComparison = useCallback(async () => {
    setConflictCompareOpen(true);
    setConflictComparisonLoading(true);
    setConflictComparisonError("");
    try {
      const latest = await service.getSnippetDraft(snippetId, locale);
      setConflictServerDraft(latest);
    } catch (e) {
      setConflictComparisonError(
        e instanceof Error ? e.message : "读取服务器最新草稿失败",
      );
    } finally {
      setConflictComparisonLoading(false);
    }
  }, [locale, service, snippetId]);

  // Debounced autosave; 保存 WorkingCopy 不生成 Revision。
  useEffect(() => {
    if (!dirty || saveState === "error" || saveState === "conflict" || busy)
      return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void save();
    }, 1200);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [dirty, body, save, saveState, busy]);

  const canEditSnippet =
    snippet?.authorization?.role !== "viewer" &&
    snippet?.authorization?.role !== "reviewer";
  const writable =
    display?.lifecycle !== "archived" &&
    canEditSnippet &&
    (saveState !== "error" || retiredAsset) &&
    !busy;

  previewHost.current = useMemo(
    () =>
      createPreviewHost({
        locale,
        projectId,
        assetService,
        drawings: drawingHost.kdocDrawingService,
        editorService,
        snippetService: service,
        onOpenSnippet: (targetSnippetId, targetLocale) => {
          openSnippetInNewTab({
            projectId,
            snippetId: targetSnippetId,
            locale: targetLocale,
            demo: service.demo,
          });
        },
        onDetachSnippetRef:
          writable && !previewMode
            ? (blockId, _targetId, _revision, resolvedBody) => {
                const res = kdocRef.current?.detachSnippetRef(
                  blockId,
                  resolvedBody,
                );
                if (res?.inserted) {
                  setNotice(
                    "已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销。",
                  );
                } else if (res?.error) {
                  setNotice(res.error);
                }
              }
            : undefined,
      }),
    [
      assetService,
      drawingHost.kdocDrawingService,
      editorService,
      locale,
      previewMode,
      projectId,
      service,
      writable,
    ],
  );

  const handleBodyChange = useCallback(
    (nextBody: SnippetBody | null, invalid: string) => {
      setInvalidContent(invalid);
      if (!nextBody) return;
      setBody(nextBody);
      // Editor normalization on mount must not count as an edit.
      if (JSON.stringify(nextBody) !== savedBodyRef.current) {
        setDirty(true);
        if (retiredAsset && JSON.stringify(nextBody) !== JSON.stringify(body)) {
          setRetiredAsset(false);
          setSaveState("saved");
        }
      }
    },
    [body, retiredAsset],
  );

  // 提交审核：把已保存草稿冻结为不可变修订（不批准、不发布）。
  const submitForReview = useCallback(async () => {
    setBusy(true);
    setSubmitOpen(false);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    try {
      // Freeze binds the exact saved wire token: flush pending edits first and
      // take the basis from the save response, never from a stale closure.
      let basis: CoreSnippetDraft | null = draft;
      if (dirty) basis = await save();
      if (!basis) throw new Error("草稿尚未成功保存，未冻结修订");
      const revision = await service.createSnippetRevision(
        snippetId,
        locale,
        {
          expectedWorkingCopyVersion: basis.workingCopyVersion,
          expectedApprovedRevision: basis.approvedRevision,
        },
        idempotencyKey("snpfreeze"),
      );
      setNotice(
        `已冻结为不可变修订 #${revision.revision}（未批准）；请在修订历史中选择批准。消费者引用不受影响。`,
      );
      await reload();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNotice(
        status === 409
          ? "冻结失败 (409)：草稿或批准基线已变化，请重新加载后重试。"
          : e instanceof Error
            ? e.message
            : "提交审核失败",
      );
    } finally {
      setBusy(false);
    }
  }, [dirty, draft, locale, reload, save, service, snippetId]);

  const sortedRevisionsAsc = useMemo(
    () => [...revisions].sort((a, b) => a.revision - b.revision),
    [revisions],
  );
  const latestPendingRevision = useMemo(
    () =>
      [...revisions]
        .filter((r) => r.approvedAt === null)
        .sort((a, b) => b.revision - a.revision)[0] ?? null,
    [revisions],
  );

  const openSnippetReview = useCallback(
    (opts: {
      targetKind: "revision" | "draft";
      revisionNumber?: number;
      baseRevisionNumber?: number | null;
      initialView?: ReviewViewMode;
    }) => {
      const approvedRevNum = draft?.approvedRevision ?? null;
      setReviewSwitchError("");
      setReviewActionError("");
      setReviewActionSuccess("");
      setReviewInitialView(opts.initialView ?? "diff");
      if (opts.targetKind === "draft") {
        setReviewTargetKind("draft");
        setReviewTargetRev(null);
        const fallbackBase =
          opts.baseRevisionNumber !== undefined
            ? opts.baseRevisionNumber
            : (approvedRevNum ??
              (sortedRevisionsAsc.length > 0
                ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
                : null));
        setReviewBaseRev(
          fallbackBase !== null
            ? (revisions.find((r) => r.revision === fallbackBase) ?? null)
            : null,
        );
      } else {
        const targetNum =
          opts.revisionNumber ??
          latestPendingRevision?.revision ??
          approvedRevNum ??
          (sortedRevisionsAsc.length > 0
            ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
            : undefined);
        const target = targetNum
          ? (revisions.find((r) => r.revision === targetNum) ?? null)
          : null;
        setReviewTargetKind("revision");
        setReviewTargetRev(target);
        let baseNum = opts.baseRevisionNumber;
        if (baseNum === undefined) {
          if (approvedRevNum !== null && approvedRevNum !== targetNum) {
            baseNum = approvedRevNum;
          } else if (target) {
            const idx = sortedRevisionsAsc.findIndex(
              (r) => r.revision === target.revision,
            );
            baseNum = idx > 0 ? sortedRevisionsAsc[idx - 1].revision : null;
          } else {
            baseNum = null;
          }
        }
        setReviewBaseRev(
          baseNum !== null && baseNum !== undefined
            ? (revisions.find((r) => r.revision === baseNum) ?? null)
            : null,
        );
      }
      setViewMode("review");
    },
    [
      draft?.approvedRevision,
      latestPendingRevision,
      revisions,
      sortedRevisionsAsc,
    ],
  );

  const handleSelectReviewTarget = useCallback(
    (nextValue: string) => {
      const approvedRevNum = draft?.approvedRevision ?? null;
      setReviewSwitchError("");
      setReviewActionError("");
      setReviewActionSuccess("");
      if (nextValue === "__draft__") {
        setReviewTargetKind("draft");
        setReviewTargetRev(null);
        if (!reviewBaseRev) {
          const fallbackNum =
            approvedRevNum ??
            (sortedRevisionsAsc.length > 0
              ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
              : null);
          setReviewBaseRev(
            fallbackNum !== null
              ? (revisions.find((r) => r.revision === fallbackNum) ?? null)
              : null,
          );
        }
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      const nextTarget = revisions.find((r) => r.revision === nextNum) ?? null;
      if (!nextTarget) {
        setReviewSwitchError(`未找到修订 #${nextNum}`);
        return;
      }
      setReviewTargetKind("revision");
      setReviewTargetRev(nextTarget);
      let nextBaseNum: number | null = null;
      if (approvedRevNum !== null && approvedRevNum !== nextNum) {
        nextBaseNum = approvedRevNum;
      } else {
        const idx = sortedRevisionsAsc.findIndex((r) => r.revision === nextNum);
        if (idx > 0) nextBaseNum = sortedRevisionsAsc[idx - 1].revision;
      }
      setReviewBaseRev(
        nextBaseNum !== null
          ? (revisions.find((r) => r.revision === nextBaseNum) ?? null)
          : null,
      );
    },
    [draft?.approvedRevision, reviewBaseRev, revisions, sortedRevisionsAsc],
  );

  const handleSelectReviewBase = useCallback(
    (nextValue: string) => {
      setReviewSwitchError("");
      if (nextValue === "__initial__") {
        setReviewBaseRev(null);
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      const nextBase = revisions.find((r) => r.revision === nextNum) ?? null;
      if (!nextBase) {
        setReviewSwitchError(`未找到基准修订 #${nextNum}`);
        return;
      }
      setReviewBaseRev(nextBase);
    },
    [revisions],
  );

  // 批准精确修订：一次性 approvedAt/approvedBy 对；批准指针移动到该修订（ADR-018：无退回动作）。
  const handleReviewApprove = useCallback(async () => {
    if (reviewTargetKind !== "revision" || !reviewTargetRev || busy) return;
    const revNum = reviewTargetRev.revision;
    setBusy(true);
    setReviewActionError("");
    setReviewActionSuccess("");
    try {
      await service.approveSnippetRevision(
        snippetId,
        locale,
        revNum,
        { expectedApprovedRevision: draft?.approvedRevision ?? null },
        identityTaggedRef.current,
        idempotencyKey("snpapprove"),
      );
      const [identity, draftTagged, revs] = await Promise.all([
        service.getSnippet(snippetId),
        service.getSnippetDraft(snippetId, locale),
        service.listSnippetRevisions(snippetId, locale),
      ]);
      setSnippet(identity.value);
      identityTaggedRef.current = identity.etag;
      setDraft(draftTagged.value);
      setDraftEtag(draftTagged.etag);
      setDisplay(
        snippetDisplayStateFrom(identity.value, draftTagged.value, revs),
      );
      setRevisions(revs);
      const refreshedTarget = revs.find((r) => r.revision === revNum) ?? null;
      setReviewTargetRev(refreshedTarget);
      reviewMutatedRef.current = true;
      setReviewActionSuccess(
        `修订 #${revNum} 已批准；批准指针已移动，历史修订与既有消费者引用保持不变。`,
      );
    } catch (e) {
      const status = (e as { status?: number }).status;
      setReviewActionError(
        status === 409
          ? "批准失败 (409)：该修订已批准或批准基线已变化。"
          : status === 412
            ? "批准失败 (412)：Snippet 标识已变化，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "批准失败",
      );
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    draft?.approvedRevision,
    locale,
    reviewTargetKind,
    reviewTargetRev,
    service,
    snippetId,
  ]);

  useEffect(() => {
    if (viewMode !== "editor" || !previewMode || typeof window === "undefined")
      return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"], dialog')
      ) {
        event.preventDefault();
        setPreviewMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, previewMode]);

  const archiveSnippet = useCallback(async () => {
    setBusy(true);
    setArchiveOpen(false);
    try {
      await service.archiveSnippet(
        snippetId,
        identityTaggedRef.current,
        idempotencyKey("snparchive"),
      );
      notifyNavCountsChanged("snippets");
      setNotice(
        "已归档：该 Snippet 的全部写路径已冻结；既有已批准引用仍可读取。",
      );
      await reload();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNotice(
        status === 412
          ? "归档失败 (412)：Snippet 标识已变化，请刷新后重试。"
          : e instanceof Error
            ? e.message
            : "归档失败",
      );
    } finally {
      setBusy(false);
    }
  }, [reload, service, snippetId]);

  const openDocumentEditor = (documentId: string) => {
    if (onOpenDocument) {
      onOpenDocument(documentId);
      return;
    }
    window.location.hash = buildSpaceDocHash({
      projectId,
      documentId,
      demo: demoMode ? "fixture" : false,
    });
  };

  const handleConfirmRestore = useCallback(async () => {
    if (!draft || !restoreTarget || restoreBusy) return;
    const target = restoreTarget;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    setRestoreBusy(true);
    setRestoreError("");
    try {
      const saved = await service.saveSnippetDraft(
        snippetId,
        locale,
        {
          body: structuredClone(target.body),
          expectedApprovedRevision: draft.approvedRevision,
        },
        draftEtag,
      );
      setDraft(saved.value);
      setDraftEtag(saved.etag);
      setBody(structuredClone(saved.value.body));
      savedBodyRef.current = JSON.stringify(saved.value.body);
      setDirty(false);
      setInvalidContent("");
      setRetiredAsset(false);
      setSaveState("saved");
      setConflictCompareOpen(false);
      setConflictServerDraft(null);
      setReloadToken((t) => t + 1);
      try {
        setDisplay(
          snippetDisplayStateFrom(
            snippet ?? { lifecycle: "active" },
            saved.value,
            revisions,
          ),
        );
      } catch {
        // Restore already persisted; display refresh failure must not look like
        // a failed restore.
      }
      setRestoreTarget(null);
      setHistoryOpen(false);
      if (viewMode === "review") {
        setViewMode("editor");
      }
      const msg = `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`;
      setNotice(msg);
      toast.success(msg);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 409 || status === 412) {
        setSaveState("conflict");
      }
      setRestoreError(formatRestoreRevisionError(e));
    } finally {
      setRestoreBusy(false);
    }
  }, [
    draft,
    draftEtag,
    locale,
    restoreBusy,
    restoreTarget,
    service,
    snippetId,
    viewMode,
  ]);

  const canRestoreHistory =
    display?.lifecycle !== "archived" &&
    canEditSnippet &&
    saveState !== "conflict" &&
    saveState !== "saving" &&
    !busy &&
    !restoreBusy;

  const restoreDisabledReason =
    display?.lifecycle === "archived"
      ? "Snippet 已归档，所有写操作已冻结。"
      : !canEditSnippet
        ? "当前账号无复用内容编辑权限，无法修改草稿。"
        : saveState === "conflict"
          ? "当前草稿存在并发冲突，请先比较或重新加载后再还原。"
          : saveState === "saving"
            ? "当前草稿正在保存，请稍候再还原。"
            : busy || restoreBusy
              ? "当前有操作正在进行，请稍候。"
              : undefined;

  const restoreDialog = (
    <RestoreRevisionDialog
      open={restoreTarget !== null}
      revision={restoreTarget?.revision ?? null}
      revisionTitle={snippet?.name ?? snippetId}
      dirty={dirty}
      busy={restoreBusy}
      error={restoreError}
      extraNote="仅恢复片段正文内容，不影响既有消费方引用的已批准修订。"
      onConfirm={handleConfirmRestore}
      onClose={() => {
        if (!restoreBusy) {
          setRestoreTarget(null);
          setRestoreError("");
        }
      }}
    />
  );

  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载复用内容编辑器…"
      />
    );
  if (!draft)
    return (
      <div className="flex-1 flex flex-col bg-background text-foreground">
        <AsyncState
          variant="page"
          error={{
            message: error || "片段不存在或不可见",
            err:
              loadErrorStatus !== undefined
                ? { status: loadErrorStatus }
                : undefined,
          }}
          title="无法打开复用内容编辑器"
          primaryAction={{ label: "重试", onClick: () => void reload() }}
          secondaryAction={{
            label:
              loadErrorStatus === 401 || loadErrorStatus === 403
                ? "重新登录"
                : "← 返回复用内容列表",
            onClick: () => {
              if (loadErrorStatus === 401 || loadErrorStatus === 403) {
                window.location.hash = "#/login";
              } else {
                onBack();
              }
            },
          }}
        />
      </div>
    );

  const latestRevisionObj = revisions.reduce<CoreSnippetRevision | null>(
    (best, r) => (!best || r.revision > best.revision ? r : best),
    null,
  );
  const latestRevision = latestRevisionObj?.revision ?? 0;
  const approvedRevision = draft.approvedRevision;
  const approvedSnapshot =
    approvedRevision !== null
      ? (revisions.find((r) => r.revision === approvedRevision) ?? null)
      : null;
  const currentBody = body ?? draft.body;
  const snippetSubmitState = snippetSubmissionState({
    approvedRevision,
    approvedSnapshot,
    latestRevision: latestRevisionObj,
    currentBody,
    dirty,
    fallbackDirty: display?.draftDirty,
    writable,
    previewMode,
  });
  const previewBody: SnippetBody | null =
    dirty && body ? body : (draft?.body ?? null);

  if (viewMode === "review") {
    const isDraftTarget = reviewTargetKind === "draft";
    const isArchived = display?.lifecycle === "archived";
    const isTargetApproved = Boolean(reviewTargetRev?.approvedAt);
    const isCurrentPointer =
      !isDraftTarget && approvedRevision === reviewTargetRev?.revision;
    const canApproveReview =
      !isDraftTarget &&
      !isArchived &&
      reviewTargetRev?.approvedAt === null &&
      !busy;

    const mappedRevisions: ContentReviewRevisionItem[] = revisions.map((r) => {
      const tags = [
        r.approvedAt === null ? "待批准" : null,
        r.revision === approvedRevision ? "已批准" : null,
      ]
        .filter(Boolean)
        .join("·");
      return {
        revision: r.revision,
        title: snippet?.name ?? snippetId,
        body: r.body,
        tag: tags || null,
      };
    });

    const mappedTargetRev = reviewTargetRev
      ? (mappedRevisions.find((r) => r.revision === reviewTargetRev.revision) ??
        null)
      : null;
    const mappedBaseRev = reviewBaseRev
      ? (mappedRevisions.find((r) => r.revision === reviewBaseRev.revision) ??
        null)
      : null;

    const editorialStatusBadge = isDraftTarget ? (
      <StatusBadge tone={dirty ? "warning" : "accent"} dot={dirty}>
        当前编辑草稿{dirty ? " (未保存)" : ""}
      </StatusBadge>
    ) : isArchived ? (
      <StatusBadge tone="neutral">已归档</StatusBadge>
    ) : isCurrentPointer ? (
      <StatusBadge tone="success" icon="check_circle">
        当前批准指针 (修订 #{reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    ) : isTargetApproved ? (
      <StatusBadge tone="success">
        已批准历史修订 (#{reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    ) : (
      <StatusBadge tone="info" dot>
        待批准 (修订 #{reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    );

    const metadataRows = [
      {
        label: isDraftTarget ? "对比目标" : "审校修订",
        value: (
          <span className="font-mono font-semibold text-primary">
            {isDraftTarget
              ? `当前编辑片段 (基于 #${reviewBaseRev?.revision ?? "初始"})`
              : `修订 #${reviewTargetRev?.revision ?? "?"} (基于 #${reviewBaseRev?.revision ?? "初始"})`}
          </span>
        ),
      },
      ...(!isDraftTarget && reviewTargetRev
        ? [
            {
              label: "创建时间",
              value: new Date(reviewTargetRev.createdAt).toLocaleString(
                "zh-CN",
              ),
            },
            {
              label: "批准状态",
              value: reviewTargetRev.approvedAt
                ? `已批准 · ${new Date(reviewTargetRev.approvedAt).toLocaleString("zh-CN")} (${reviewTargetRev.approvedBy ?? "未知"})`
                : "尚未批准",
            },
          ]
        : [
            {
              label: "当前批准指针",
              value: (
                <span className="font-mono">
                  {approvedRevision !== null
                    ? `修订 #${approvedRevision}`
                    : "无 (尚未批准)"}
                </span>
              ),
            },
          ]),
      {
        label: "内容构成",
        value: display?.contentKinds.length
          ? display.contentKinds.join(" · ")
          : "—",
      },
      {
        label: "生命周期",
        value: isArchived ? "已归档（写冻结）" : "使用中",
      },
      {
        label: "被引用文档",
        value: `${new Set(references.map((r) => r.documentId)).size} 篇`,
      },
    ];

    const mappedDecisions = [...revisions]
      .sort((a, b) => b.revision - a.revision)
      .map((r) => ({
        key: r.revision,
        headline: `修订 #${r.revision} · ${r.approvedAt ? "已批准" : "已冻结（待批准）"}`,
        actor: r.approvedBy ?? undefined,
        timestamp: r.approvedAt
          ? `批准于 ${new Date(r.approvedAt).toLocaleString("zh-CN")}`
          : `创建于 ${new Date(r.createdAt).toLocaleString("zh-CN")}`,
      }));

    return (
      <>
        <ContentReviewWorkbench
          entityKind="snippet"
          entityLabel="复用内容"
          backLabel="返回复用内容"
          locale={locale}
          onBack={() => {
            setViewMode("editor");
            if (reviewMutatedRef.current) {
              reviewMutatedRef.current = false;
              void reload();
            }
          }}
          targetMode={reviewTargetKind}
          draftTarget={{
            title: snippet?.name ?? snippetId,
            body: currentBody,
            workingCopyVersion: draft.workingCopyVersion,
            dirty,
          }}
          revisions={mappedRevisions}
          targetRev={mappedTargetRev}
          baseRev={mappedBaseRev}
          approvedRevisionNumber={approvedRevision}
          onSelectTarget={handleSelectReviewTarget}
          onSelectBase={handleSelectReviewBase}
          switchError={reviewSwitchError}
          editorialStatusBadge={editorialStatusBadge}
          titleFallback={snippet?.name ?? snippetId}
          subtitleLine={`可复用片段 · ${localeLabel(locale)} · 消费者引用固定精确已批准修订`}
          isArchived={isArchived}
          isPendingReviewBadge={
            !isDraftTarget && reviewTargetRev?.approvedAt === null
          }
          isolationBanner={{
            draftContent: (
              <>
                <span className="font-semibold">草稿对比提示：</span>
                当前正在将<span className="font-medium">「当前编辑片段」</span>
                与
                {reviewBaseRev
                  ? `不可变修订 #${reviewBaseRev.revision}${reviewBaseRev.revision === approvedRevision ? "（当前已批准）" : ""}`
                  : "初始空白基线"}
                进行差异对比。此对比仅用于核对当前修改，不会生成
                Revision；消费者文档继续固定其既有已批准修订。
              </>
            ),
            revisionContent: (
              <>
                <span className="font-semibold">隔离保护提示：</span>
                当前正在查看不可变修订 #{reviewTargetRev?.revision ?? "?"}
                。消费者文档中的关联引用始终固定其选择的精确已批准修订，绝不因新修订批准而静默升级；升级仅在消费者草稿显式执行。
              </>
            ),
          }}
          isolationSectionNote="批准只将当前片段的批准指针移动到选定修订，为后续新插入与显式升级提供候选；既有消费者引用与线上发布制品保持原固定修订不变。"
          decisionPanel={{
            mode: "approve_only",
            statusBadge: {
              label: isArchived
                ? "已冻结"
                : isTargetApproved
                  ? "已批准"
                  : "待批准",
              tone: isArchived
                ? "neutral"
                : isTargetApproved
                  ? "success"
                  : "warning",
            },
            canApprove: canApproveReview,
            disabledExplanation: isArchived
              ? "Snippet 已归档，所有写操作已冻结。"
              : isTargetApproved
                ? "该修订已批准（不可重复批准；如需调整请编辑草稿并冻结新修订）。"
                : "当前不可批准。",
            busy,
            actionError: reviewActionError,
            actionSuccess: reviewActionSuccess,
            onApprove: handleReviewApprove,
            approveLabel: reviewTargetRev
              ? `批准此修订 (#${reviewTargetRev.revision})`
              : "批准此修订",
            policyNote:
              "Snippet 修订冻结即不可变（无退回流转）；批准选择一个精确已存在的未批准修订并移动批准指针，消费者引用保持原固定修订。",
          }}
          metadataRows={metadataRows}
          decisions={mappedDecisions}
          decisionsTitle={`修订记录 (${revisions.length})`}
          previewHost={previewHost}
          initialView={reviewInitialView}
          emptyDiffCopy={
            isDraftTarget
              ? "当前编辑片段与所选基准修订正文完全一致，无内容块差异。"
              : "两版本片段正文完全一致，无内容块差异。"
          }
          fullTextEmptyCopy={
            isDraftTarget ? "当前编辑片段没有内容块。" : "该修订没有内容块。"
          }
          restoreAction={
            !isDraftTarget && reviewTargetRev
              ? {
                  canRestore: canRestoreHistory,
                  disabledReason: restoreDisabledReason,
                  busy: restoreBusy,
                  onRestore: (revNum) => {
                    const found =
                      revisions.find((r) => r.revision === revNum) ??
                      reviewTargetRev;
                    if (!found) return;
                    setRestoreError("");
                    setRestoreTarget(found);
                  },
                }
              : undefined
          }
        />
        {restoreDialog}
      </>
    );
  }

  const hasOpenZenOverlay =
    historyOpen ||
    archiveOpen ||
    submitOpen ||
    conflictCompareOpen ||
    assetPickerRequest !== null ||
    pendingNavConfirm !== null ||
    discardConfirmOpen ||
    overwriteConfirmOpen ||
    restoreTarget !== null;

  const snippetEditorialTone =
    display?.lifecycle === "archived"
      ? "neutral"
      : latestPendingRevision
        ? "info"
        : approvedRevision !== null
          ? "success"
          : "warning";
  const snippetEditorialLabel =
    display?.lifecycle === "archived"
      ? "已归档"
      : latestPendingRevision
        ? "待批准"
        : approvedRevision !== null
          ? "已批准"
          : "草稿";

  return (
    <div
      ref={workspaceRef}
      className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-zen-mode={zenMode ? "true" : undefined}
    >
      <ContentEditorActionBar
        leftSlot={
          <Button
            variant="ghost"
            size="xs"
            type="button"
            onClick={() => {
              if (dirty) {
                setPendingNavConfirm({ type: "back" });
                return;
              }
              onBack();
            }}
          >
            <ConsoleIcon name="arrow_back" size={16} />
            返回复用内容列表
          </Button>
        }
        zenMode={zenMode}
        onZenModeChange={setZenMode}
        editorWidthMode={editorWidthMode}
        onEditorWidthModeChange={setEditorWidthMode}
        editorVariant={editorVariant}
        onEditorVariantChange={setEditorVariant}
        previewMode={previewMode}
        onTogglePreview={() => setPreviewMode((prev) => !prev)}
        hasOpenOverlay={hasOpenZenOverlay}
        undoDisabled={!writable || !kdocRef.current?.canUndo()}
        onUndo={() => kdocRef.current?.undo()}
        redoDisabled={!writable || !kdocRef.current?.canRedo()}
        onRedo={() => kdocRef.current?.redo()}
        zenSaveStatusTestId="snippet-save-status"
        zenSaveStatusText={
          saveState === "saving"
            ? "自动保存中…"
            : saveState === "conflict"
              ? "保存冲突；本地输入已保留"
              : saveState === "error"
                ? "保存失败；本地输入已保留"
                : dirty
                  ? "有未保存修改"
                  : `✓ 工作副本已自动保存${approvedRevision !== null ? ` (基于修订 #${approvedRevision})` : ""}`
        }
        saveDisabled={!writable || !dirty || busy}
        onSave={() => void save()}
        submitReady={snippetSubmitState.submitReady}
        submitDisabled={!snippetSubmitState.submitReady}
        submitTitle={
          !snippetSubmitState.canSubmit
            ? "当前状态不可提交审核"
            : !snippetSubmitState.hasUnapprovedChanges &&
                approvedRevision !== null
              ? `当前内容与已批准修订 #${approvedRevision} 一致，修改后可再次提交审核`
              : snippetSubmitState.matchesLatestPendingRevision &&
                  latestRevisionObj
                ? `当前内容已冻结为待批准修订 #${latestRevisionObj.revision}，请在「审阅修订」中批准，或修改内容后重新提交`
                : "将当前工作副本冻结为不可变修订"
        }
        onSubmit={() => setSubmitOpen(true)}
        reviewAction={
          latestPendingRevision
            ? {
                label: "审阅修订",
                onClick: () =>
                  openSnippetReview({
                    targetKind: "revision",
                    revisionNumber: latestPendingRevision.revision,
                    initialView: "diff",
                  }),
              }
            : null
        }
        onOpenHistory={() => setHistoryOpen(true)}
        moreTriggerRef={snippetMoreTriggerRef}
        moreTestId="snippet-editor-more-btn"
        moreAriaLabel="更多复用内容操作"
        moreMenuItems={
          <DropdownMenuItem
            disabled={display?.lifecycle === "archived" || busy}
            onSelect={() => setArchiveOpen(true)}
          >
            <ConsoleIcon name="archive" size={14} />
            归档此复用内容
          </DropdownMenuItem>
        }
        propertiesPanel={properties}
      />
      {previewMode && (
        <ContentEditorPreviewBanner
          description={
            dirty
              ? "只读预览 · 当前编辑内容（未保存草稿），消费者引用固定精确已批准修订"
              : approvedRevision !== null && !display?.draftDirty
                ? `只读预览 · 当前与已批准修订 #${approvedRevision} 一致`
                : "只读预览 · 当前复用内容工作副本，非已批准修订"
          }
          onExitPreview={() => setPreviewMode(false)}
        />
      )}

      {saveState === "conflict" && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="w-full flex flex-wrap items-center gap-2">
            <span>
              并发冲突：服务器草稿或批准基线已更新；自动保存已暂停，本地输入已保留。
            </span>
            <Button
              variant="outline"
              size="xs"
              type="button"
              onClick={() => void openConflictComparison()}
            >
              比较服务器草稿
            </Button>
            <Button
              variant="outline"
              size="xs"
              type="button"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              disabled={busy}
              onClick={() => setDiscardConfirmOpen(true)}
            >
              放弃本地并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert
          role="status"
          className="mx-4 mt-2 border-border bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="w-full flex items-start justify-between gap-3 text-xs">
            <span>{notice}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setNotice("")}
              aria-label="关闭提示"
            >
              <ConsoleIcon name="close" size={15} />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {invalidContent && (
        <Alert variant="destructive" role="alert" className="mx-4 mt-2">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="text-xs">
            {invalidContent}
          </AlertDescription>
        </Alert>
      )}

      <div className="editor-columns flex min-h-0 flex-1 overflow-hidden">
        {/* Editor canvas */}
        <div className="editor-canvas flex-1 overflow-y-auto min-w-0">
          <div
            data-width={editorWidthMode}
            className={`editor-page mx-auto ${getEditorPageWidthClass(editorWidthMode)} py-8`}
          >
            <ContentEditorHeader
              barTestId="snippet-locale-bar"
              localeSlot={
                availableLocales.length > 1 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-7 shrink-0 gap-1.5 font-medium text-foreground"
                        aria-label={`当前语言 ${localeLabel(locale)} · 切换语言`}
                        data-testid="snippet-locale-dropdown-trigger"
                      >
                        <ConsoleIcon name="translate" size={13} />
                        <span>{localeLabel(locale)}</span>
                        <ConsoleIcon name="expand_more" size={13} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-60">
                      <DropdownMenuLabel className="text-xs text-muted-foreground">
                        可用语言工作副本（{availableLocales.length}）
                      </DropdownMenuLabel>
                      {availableLocales.map((candidate) => {
                        const active = candidate === locale;
                        return (
                          <DropdownMenuItem
                            key={candidate}
                            aria-current={active ? "page" : undefined}
                            onSelect={() => {
                              if (candidate === locale) return;
                              if (dirty) {
                                setPendingNavConfirm({
                                  type: "locale",
                                  locale: candidate,
                                });
                                return;
                              }
                              setLocale(candidate);
                            }}
                          >
                            <ConsoleIcon
                              name="check"
                              size={13}
                              className={
                                active
                                  ? "text-primary opacity-100"
                                  : "opacity-0"
                              }
                            />
                            <span>{localeLabel(candidate)}</span>
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <span
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground"
                    title="每个语言拥有独立的工作副本与批准指针；复用内容创建时只开启一个语言，合同暂不支持为已有复用内容新增语言变体。"
                  >
                    <ConsoleIcon name="translate" size={13} />
                    <span>{localeLabel(locale)}</span>
                  </span>
                )
              }
              editorialBadge={{
                label: snippetEditorialLabel,
                tone: snippetEditorialTone,
              }}
              syncBadge={
                approvedRevision !== null
                  ? snippetSubmitState.hasUnapprovedChanges
                    ? {
                        label: "有未提审修改",
                        tone: "warning",
                        testId: "snippet-unapproved-changes-badge",
                      }
                    : {
                        label: "已同步",
                        tone: "neutral",
                        variant: "outline",
                        testId: "snippet-approved-synced-badge",
                      }
                  : null
              }
              previewMode={previewMode}
              saveStatusTestId="snippet-header-save-status"
              saveStatusText={
                busy
                  ? "处理中…"
                  : saveState === "saving"
                    ? "正在保存…"
                    : saveState === "conflict"
                      ? "保存冲突"
                      : saveState === "error"
                        ? "保存失败"
                        : dirty
                          ? "未保存"
                          : "已保存"
              }
              revisionBaselineText={
                previewMode
                  ? "预览为当前草稿内容"
                  : approvedRevision !== null
                    ? snippetSubmitState.hasUnapprovedChanges
                      ? `已批准修订 #${approvedRevision}`
                      : `最新批准修订 #${approvedRevision}`
                    : "暂无已批准修订"
              }
              compareDraftAction={
                approvedRevision !== null &&
                snippetSubmitState.hasUnapprovedChanges
                  ? {
                      label: "对比差异",
                      onClick: () =>
                        openSnippetReview({
                          targetKind: "draft",
                          baseRevisionNumber: approvedRevision,
                          initialView: "diff",
                        }),
                    }
                  : null
              }
              pendingReviewAction={
                latestPendingRevision
                  ? {
                      label: `待批准修订 #${latestPendingRevision.revision} (审阅差异)`,
                      onClick: () =>
                        openSnippetReview({
                          targetKind: "revision",
                          revisionNumber: latestPendingRevision.revision,
                          initialView: "diff",
                        }),
                    }
                  : null
              }
            >
              <h1 className="text-3xl font-bold tracking-tight text-foreground break-words">
                {snippet?.name ?? snippetId}
              </h1>
              <p className="mt-2 text-xs text-muted-foreground">
                可复用片段 ·
                保存只更新当前语言工作副本，「提交审核」冻结为不可变修订；消费者引用固定精确已批准修订，升级仅在消费者草稿显式进行。
              </p>
            </ContentEditorHeader>
            {previewMode ? (
              previewBody && (
                <SnippetBodyPreview
                  body={previewBody}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                  previewHost={previewHost}
                />
              )
            ) : draft ? (
              <SnippetEditorSurface
                key={reloadToken}
                ref={kdocRef}
                draft={draft}
                projectId={projectId}
                assetService={assetService}
                imageDisplay={imageDisplay}
                attachmentDisplay={attachmentDisplay}
                previewHost={previewHost}
                real={contractMode}
                editable={writable && !previewMode}
                variant={editorVariant}
                highlightBlockId={highlightBlockId}
                onBodyChange={handleBodyChange}
                onRequestAsset={setAssetPickerRequest}
                onRequestSnippetRef={() => {
                  if (writable && !previewMode) setSnippetPickerOpen(true);
                }}
                attachmentActions={attachmentActionsRef}
                onCopyBlockLink={(blockId) => void copyBlockLink(blockId)}
                onDownloadAttachment={(assetId) =>
                  void downloadAttachment(assetId)
                }
              />
            ) : null}
          </div>
        </div>

        {/* Properties Inspector */}
        <EditorProperties panel={properties} title="复用内容属性">
          <section>
            <h3 className="editor-properties-label mb-2">基础状态</h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">编校状态</dt>
                <dd>
                  <StatusBadge tone={snippetEditorialTone} dot>
                    {snippetEditorialLabel}
                  </StatusBadge>
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">当前生效修订</dt>
                <dd>
                  <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
                    {approvedRevision !== null
                      ? `修订 #${approvedRevision}`
                      : "无（尚未批准）"}
                  </span>
                </dd>
              </div>
              {approvedRevision !== null &&
                snippetSubmitState.hasUnapprovedChanges && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-xs text-warning-surface-foreground">
                    <span>草稿相对修订 #{approvedRevision} 有未提审修改</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto shrink-0 px-1 py-0 text-xs font-semibold underline hover:opacity-80"
                      onClick={() =>
                        openSnippetReview({
                          targetKind: "draft",
                          baseRevisionNumber: approvedRevision,
                          initialView: "diff",
                        })
                      }
                    >
                      对比
                    </Button>
                  </div>
                )}
              {latestPendingRevision && (
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  onClick={() =>
                    openSnippetReview({
                      targetKind: "revision",
                      revisionNumber: latestPendingRevision.revision,
                      initialView: "diff",
                    })
                  }
                  className="w-full mt-1"
                >
                  <ConsoleIcon name="fact_check" size={14} />
                  <span>
                    审阅待批准修订 #{latestPendingRevision.revision} →
                  </span>
                </Button>
              )}
              <div className="flex items-start justify-between gap-3 pt-1">
                <dt className="text-muted-foreground shrink-0">内容构成</dt>
                <dd
                  className="text-foreground font-medium text-right max-w-[65%]"
                  title={
                    display?.contentKinds.length
                      ? "根据正文包含的块类型自动识别，随编辑内容变化，无需手动选择。"
                      : undefined
                  }
                >
                  {display?.contentKinds.length
                    ? display.contentKinds.join(" · ")
                    : "—"}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">生命周期</dt>
                <dd className="text-foreground font-medium">
                  {display?.lifecycle === "archived"
                    ? "已归档（写冻结）"
                    : "使用中"}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">当前编辑语言</dt>
                <dd className="text-foreground font-medium">{locale}</dd>
              </div>
            </dl>
          </section>

          {/* Referenced locations with upgrade hints */}
          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="editor-properties-label">
                被引用情况（{new Set(references.map((r) => r.documentId)).size}{" "}
                篇文档）
              </h3>
              <ConsoleIcon
                name="link"
                size={15}
                className="text-muted-foreground"
              />
            </div>
            <div className="space-y-1.5">
              {references.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  暂无消费者引用
                </div>
              ) : (
                references.map((ref) => {
                  const upgrade = display
                    ? snippetUpgradeState(ref, display)
                    : null;
                  const title = contractMode
                    ? null
                    : resolveDocumentTitle(ref.documentId);
                  return (
                    <div
                      key={`${ref.documentId}-${ref.locale}-${ref.source}-${ref.revision ?? "draft"}-${ref.blockId}`}
                      className={`p-2 rounded-md border text-xs space-y-1 ${
                        upgrade?.state === "upgradable"
                          ? "border-warning-border bg-warning-surface/70"
                          : "border-border bg-card"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-foreground truncate">
                          {title ?? ref.documentId}
                        </span>
                        {upgrade?.state === "frozen" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-muted text-muted-foreground flex-shrink-0">
                            #{upgrade.revision} 已固化
                          </span>
                        )}
                        {upgrade?.state === "current" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-success-surface text-success-surface-foreground border border-success-border flex-shrink-0">
                            #{upgrade.revision} 固化
                          </span>
                        )}
                        {upgrade?.state === "upgradable" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-warning-surface text-warning-surface-foreground border border-warning-border font-medium flex-shrink-0">
                            #{upgrade.fromRevision} 待升级（可用 #
                            {upgrade.toRevision}）
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {ref.source === "working_copy"
                          ? "消费者工作副本"
                          : `消费者不可变修订 #${ref.revision}`}{" "}
                        · {ref.locale}
                      </div>
                      {upgrade?.state === "upgradable" && (
                        <Button
                          variant="link"
                          size="xs"
                          type="button"
                          className="h-auto px-0 text-xs"
                          onClick={() => openDocumentEditor(ref.documentId)}
                        >
                          打开文档草稿更新引用
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
              升级只修改消费者文档的工作副本并需重新提审；已批准修订与既有发布制品不被追写。
            </p>
          </section>

          <div className="pt-2 border-t border-border">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => setHistoryOpen(true)}
            >
              查看修订历史{" "}
              {latestRevision > 0 ? `(#1 ~ #${latestRevision}) ` : ""}→
            </Button>
          </div>
        </EditorProperties>
      </div>

      {/* Revision history panel */}
      <RevisionHistoryModal
        open={historyOpen}
        title={`修订历史（${locale}）`}
        items={revisions.map((rev) => ({
          revision: rev.revision,
          subtitle: `创建于 ${new Date(rev.createdAt).toLocaleString("zh-CN")}${
            rev.approvedAt
              ? ` · 已批准 (${rev.approvedBy ?? "未知"})`
              : " · 未批准"
          }`,
          badges: [
            ...(display?.approvedRevision === rev.revision
              ? [{ label: "当前批准指针", tone: "success" as const }]
              : rev.approvedAt === null
                ? [{ label: "待批准", tone: "info" as const, dot: true }]
                : []),
          ],
        }))}
        emptyTitle="尚无任何修订"
        emptyDescription="编辑草稿后点击「提交审核」冻结第一个不可变修订。"
        footerNote="批准选择一个精确已存在的修订；批准指针移动后既有消费者引用保持其原固定修订，绝不静默升级。"
        onSelectDiff={(revision) => {
          setHistoryOpen(false);
          openSnippetReview({
            targetKind: "revision",
            revisionNumber: revision,
            initialView: "diff",
          });
        }}
        onSelectFull={(revision) => {
          setHistoryOpen(false);
          openSnippetReview({
            targetKind: "revision",
            revisionNumber: revision,
            initialView: "full",
          });
        }}
        canRestore={canRestoreHistory}
        restoreDisabledReason={restoreDisabledReason}
        restoringRevision={
          restoreBusy ? (restoreTarget?.revision ?? null) : null
        }
        onRestoreRevision={(revNum) => {
          const found = revisions.find((r) => r.revision === revNum) ?? null;
          if (!found) return;
          setRestoreError("");
          setRestoreTarget(found);
        }}
        onClose={() => setHistoryOpen(false)}
      />
      {restoreDialog}

      {/* Conflict comparison dialog */}
      {conflictCompareOpen &&
        (() => {
          const serverDraft = conflictServerDraft?.value ?? null;
          const sameBasis =
            serverDraft !== null &&
            (draft?.approvedRevision ?? null) ===
              (serverDraft.approvedRevision ?? null);
          const localParsed = body ? kdocToTiptap(body) : null;
          const serverParsed = serverDraft
            ? kdocToTiptap(serverDraft.body)
            : null;
          const localJSON = JSON.stringify(body ?? draft?.body ?? {}, null, 2);
          return (
            <ContentConflictDialog
              open
              title={`当前草稿已更新，本地输入已保留（${locale}）`}
              description="自动保存已暂停。仅比较同一复用内容、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。"
              basisBadgeText={
                <>
                  同一 Snippet · 语言 {locale} · 本地批准基准：
                  {draft?.approvedRevision ?? "无"} · 服务器批准基准：
                  {serverDraft
                    ? (serverDraft.approvedRevision ?? "无")
                    : "待读取"}
                </>
              }
              loading={conflictComparisonLoading}
              loadError={conflictComparisonError}
              sameBasis={sameBasis}
              hasServerData={Boolean(serverDraft)}
              localCard={{
                title: snippet?.name ?? snippetId,
                subtitle: `本地批准基准：${draft?.approvedRevision ?? "无"}`,
                badge: "当前编辑",
              }}
              serverCard={{
                title: snippet?.name ?? snippetId,
                subtitle: `ETag ${conflictServerDraft?.etag.slice(0, 18) ?? ""}… · 服务器批准基准：${serverDraft?.approvedRevision ?? "无"}`,
                badge: "已持久化",
              }}
              localBlocks={
                localParsed?.ok
                  ? ((localParsed.value.content ?? []) as JSONContent[])
                  : null
              }
              serverBlocks={
                serverParsed?.ok
                  ? ((serverParsed.value.content ?? []) as JSONContent[])
                  : null
              }
              diffEmptyCopy="本地内容与服务器草稿相同，可核对后保存以确认当前基准。"
              unconvertibleCopy="正文结构无法转换为编辑视图，请复制本地完整草稿人工核对。"
              warningNote="重新加载服务器草稿会丢弃本地未保存修改，需再次确认；保存工作副本不会生成修订。"
              localCopyPayload={localJSON}
              previewHost={previewHost}
              busy={busy}
              canOverwrite={
                sameBasis && !busy && display?.lifecycle !== "archived"
              }
              onClose={() => setConflictCompareOpen(false)}
              onReloadServer={() => setDiscardConfirmOpen(true)}
              onOverwriteServer={() => setOverwriteConfirmOpen(true)}
            />
          );
        })()}

      {/* Submit-for-review confirmation */}
      {submitOpen && (
        <ModalDialog
          label="提交审核确认"
          title="提交审核：冻结不可变修订"
          layout="panel"
          size="md"
          onClose={() => setSubmitOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setSubmitOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
              >
                冻结为新修订
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            将把当前工作副本冻结为
            {locale} 的不可变修订（编号 max+1）。冻结不等于批准：
            批准需在修订历史中显式选择。
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            消费者文档引用的既有已批准修订保持不变；升级引用只在消费者草稿显式进行。
          </p>
        </ModalDialog>
      )}

      {/* Archive confirmation */}
      {archiveOpen && (
        <ModalDialog
          label="归档确认"
          title="归档此复用内容（单向操作）"
          layout="panel"
          size="md"
          onClose={() => setArchiveOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                type="button"
                onClick={() => void archiveSnippet()}
                disabled={busy}
              >
                确认归档
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            归档后该 Snippet 在所有语言下的草稿保存、修订冻结与批准将被冻结；
            既有精确已批准引用仍可正常读取，已发布内容不受影响。归档不可撤销。
          </p>
        </ModalDialog>
      )}
      {/* 图片/附件选择（复用素材库选择器）；插入/更换结果经统一 handle 回填 */}
      {assetPickerRequest && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          demo={demoMode}
          mode={assetPickerRequest.kind === "image" ? "image" : "attachment"}
          initialAssetId={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.assetId
              : undefined
          }
          initialAltText={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.altText
              : undefined
          }
          onSelect={(result) => {
            const request = assetPickerRequest;
            setAssetPickerRequest(null);
            const handle = kdocRef.current;
            const sizeHint = {
              mediaType: result.mediaType,
              width: result.width,
              height: result.height,
            };
            if (request.mode === "insert") {
              if (request.kind === "image")
                handle?.insertImage(
                  result.assetId,
                  result.altText,
                  result.assetVersion,
                  sizeHint,
                );
              else handle?.insertAttachment(result.assetId);
              return;
            }
            if (!request.blockId) return;
            if (request.kind === "image")
              handle?.replaceAsset(
                request.blockId,
                result.assetId,
                result.altText,
                result.assetVersion,
                sizeHint,
              );
            else handle?.replaceAsset(request.blockId, result.assetId);
          }}
          onClose={() => setAssetPickerRequest(null)}
        />
      )}
      {snippetPickerOpen && writable && !previewMode && (
        <SnippetPickerModal
          projectId={projectId}
          locale={locale}
          snippetService={service}
          assetService={assetService}
          allowLinkedRef
          excludeSnippetId={snippetId}
          onInsertCopy={(pickedBody, meta) => {
            const res = kdocRef.current?.insertSnippetCopy(pickedBody);
            setSnippetPickerOpen(false);
            if (res?.inserted) {
              setNotice(
                `已将「${meta.snippetName}」作为可编辑内容插入，可按 Cmd/Ctrl+Z 撤销。`,
              );
            } else if (res?.error) {
              setNotice(res.error);
            }
          }}
          onInsertRef={(targetSnippetId, revision, meta) => {
            kdocRef.current?.insertSnippetRef(targetSnippetId, revision);
            setSnippetPickerOpen(false);
            setNotice(
              `已插入「${meta.snippetName}」的嵌套关联引用（修订 #${revision}）。`,
            );
          }}
          onClose={() => setSnippetPickerOpen(false)}
        />
      )}
      <ConfirmAction
        open={pendingNavConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavConfirm(null);
        }}
        title={
          pendingNavConfirm?.type === "locale"
            ? "切换语言并放弃未保存更改？"
            : "离开复用内容编辑器并放弃未保存更改？"
        }
        description="当前存在未保存修改，继续操作将丢失本地输入。建议先保存或复制需要保留的内容。"
        confirmLabel={
          pendingNavConfirm?.type === "locale" ? "继续切换语言" : "确认离开"
        }
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          const next = pendingNavConfirm;
          setPendingNavConfirm(null);
          if (!next) return;
          if (next.type === "locale") {
            setLocale(next.locale);
          } else {
            onBack();
          }
        }}
      />
      <ConfirmAction
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title="丢弃本地修改并重新加载？"
        description="本地未保存的复用内容修改将被丢弃并从服务器重新载入。此操作不可撤销。"
        confirmLabel="丢弃并重新加载"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          setDiscardConfirmOpen(false);
          setConflictCompareOpen(false);
          setConflictServerDraft(null);
          void reload();
        }}
      />
      <ConfirmAction
        open={overwriteConfirmOpen}
        onOpenChange={setOverwriteConfirmOpen}
        title="用本地内容替换服务器草稿？"
        description="已核对差异，确认使用本地完整内容替换服务器草稿？保存工作副本不会生成修订（Revision）。"
        confirmLabel="确认替换服务器草稿"
        cancelLabel="取消"
        confirmVariant="default"
        onConfirm={() => {
          setOverwriteConfirmOpen(false);
          if (!conflictServerDraft || !bodyRef.current) return;
          setBusy(true);
          void (async () => {
            try {
              const saved = await service.saveSnippetDraft(
                snippetId,
                locale,
                {
                  body: structuredClone(bodyRef.current!),
                  expectedApprovedRevision:
                    conflictServerDraft.value.approvedRevision,
                },
                conflictServerDraft.etag,
              );
              setDraft(saved.value);
              setDraftEtag(saved.etag);
              savedBodyRef.current = JSON.stringify(saved.value.body);
              setSaveState("saved");
              setDirty(false);
              setConflictCompareOpen(false);
              setConflictServerDraft(null);
              setNotice("已核对并使用本地内容替换服务器草稿。");
              await reload();
            } catch (e) {
              const status = (e as { status?: number }).status;
              setNotice(
                status === 412 || status === 409
                  ? "服务器草稿在确认期间再次变化，请重新读取比较；本地输入已保留。"
                  : e instanceof Error
                    ? e.message
                    : "替换服务器草稿失败",
              );
              if (status === 412 || status === 409) {
                void openConflictComparison();
              }
            } finally {
              setBusy(false);
            }
          })();
        }}
      />
      {drawingHost.drawingModal}
    </div>
  );
};

/**
 * 复用内容插入项：开放全量插入目录（含复用内容双模式选择器，运行时排除自身 snippetId）。
 */
const SNIPPET_INSERT_KINDS = insertKinds;

/**
 * Tiptap surface mounted only after the exact WorkingCopy has loaded; creating
 * the editor against a not-yet-loaded body would seed an id-less empty
 * paragraph and fail closed at the KDoc boundary. Full editor chrome (block
 * handle/menu, slash menu, drag, bubble) with the same asset capabilities as
 * the document/FAQ surfaces.
 */
const SnippetEditorSurface = forwardRef<
  KdocEditorHandle,
  {
    draft: CoreSnippetDraft;
    projectId: string;
    assetService: AssetService;
    imageDisplay: ImageDisplayRef;
    attachmentDisplay: AttachmentDisplayRef;
    previewHost: KdocPreviewHostRef;
    real: boolean;
    editable: boolean;
    variant: KdocEditorVariant;
    highlightBlockId: string | null;
    onBodyChange: (body: SnippetBody | null, invalid: string) => void;
    onRequestAsset: (request: KdocAssetRequest) => void;
    onRequestSnippetRef: () => void;
    attachmentActions: { current: AttachmentActions | null };
    onCopyBlockLink: (blockId: string) => void;
    onDownloadAttachment: (assetId: string) => void;
  }
>(function SnippetEditorSurface(
  {
    draft,
    projectId,
    assetService,
    imageDisplay,
    attachmentDisplay,
    previewHost,
    real,
    editable,
    variant,
    highlightBlockId,
    onBodyChange,
    onRequestAsset,
    onRequestSnippetRef,
    attachmentActions,
    onCopyBlockLink,
    onDownloadAttachment,
  },
  ref,
) {
  const initialContent = useMemo(() => {
    try {
      return snippetBodyToTiptap(draft.body);
    } catch {
      return {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "snippet-empty" } }],
      };
    }
    // Remount (keyed by reload token) is the only reload path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const editorService = useMemo(
    () => new HttpEditorService(DEFAULT_API_BASE_URL),
    [],
  );
  const inlineLinks = useInlineDocumentLinks(
    editorService,
    projectId,
    draft.locale,
    editable && real,
    undefined,
    previewHost,
  );
  return (
    <div className="snippet-editor">
      <KdocEditor
        ref={ref}
        {...(real && inlineLinks.editorProps)}
        value={initialContent}
        editable={editable}
        variant={variant}
        preset="classic-full"
        imageSourceMode="asset-only"
        ariaLabel="片段正文"
        locale={draft.locale}
        imageDisplay={imageDisplay}
        attachmentDisplay={attachmentDisplay}
        attachmentActions={attachmentActions}
        previewHost={previewHost}
        insertKinds={SNIPPET_INSERT_KINDS}
        uploadImage={(file) => uploadEditorImage(assetService, projectId, file)}
        importExternalImage={(input) =>
          importEditorExternalImage(assetService, projectId, input)
        }
        onRequestAsset={onRequestAsset}
        onRequestSnippetRef={onRequestSnippetRef}
        onCopyBlockLink={onCopyBlockLink}
        onDownloadAttachment={onDownloadAttachment}
        highlightBlockId={highlightBlockId}
        chrome={{ toc: false }}
        onChange={(value) => {
          const result = tiptapToKdoc(value);
          if (!result.ok) {
            onBodyChange(
              null,
              "内容不符合 KDoc：" +
                result.issues.map((i) => i.path + " " + i.message).join("; "),
            );
            return;
          }
          onBodyChange(result.value as SnippetBody, "");
        }}
      />
      {inlineLinks.picker}
    </div>
  );
});
