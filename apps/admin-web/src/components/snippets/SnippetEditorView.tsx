import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import { EditorWidthToggle } from "../editor/EditorWidthToggle.tsx";
import { EditorZenControls } from "../editor/EditorZenControls.tsx";
import {
  getEditorPageWidthClass,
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
import { ModalDialog } from "../patterns/ModalDialog.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { Alert, AlertDescription } from "@docfabric/ui/components/alert";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import { Textarea } from "@docfabric/ui/components/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { errorStatus } from "../common/listStates.ts";
import {
  KdocEditor,
  type KdocAssetRequest,
  type KdocEditorHandle,
} from "@docfabric/kdoc-editor";
import { KdocDiffView } from "@docfabric/kdoc-editor/react";
import { useInlineDocumentLinks } from "../editor/useInlineDocumentLinks.tsx";
import {
  createPreviewHost,
  openSnippetInNewTab,
} from "../../editor/previewHost.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import {
  HttpEditorService,
  type EditorService,
  type Tagged,
} from "../../services/editorService.ts";
import {
  FixtureAssetService,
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
  FixtureSnippetService,
  HttpSnippetService,
  snippetUpgradeState,
} from "../../services/snippetService.ts";
import {
  SnippetBodyPreview,
  snippetBodyToTiptap,
} from "./SnippetBodyPreview.tsx";
import { StatusChip } from "./SnippetManagementView.tsx";
import { FIXTURE_DOCUMENTS } from "../../fixtures/mockData.ts";
import { snippetSubmissionState } from "../../utils/editorialSync.ts";
import "@docfabric/kdoc-editor/styles.css";

const resolveDocumentTitle = (documentId: string): string | null =>
  FIXTURE_DOCUMENTS.find((d) => d.id === documentId)?.title ?? null;

const idempotencyKey = (prefix: string) =>
  `${prefix}-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;

/**
 * ADR-018：每个 Locale 有独立工作副本与批准指针，创建时只开启一个 Locale；
 * 合同没有「新增语言变体」操作，所以已有 Snippet 只能列出实际存在草稿的语言。
 */
const LOCALE_CANDIDATES = ["zh-CN", "en-US"] as const;
const LOCALE_LABELS: Record<string, string> = {
  "zh-CN": "简体中文 (zh-CN)",
  "en-US": "English (en-US)",
};
const localeLabel = (locale: string) => LOCALE_LABELS[locale] ?? locale;

interface SnippetEditorViewProps {
  projectId: string;
  /** 项目路由名：复制块链接需要（缺省回退 projectId）。 */
  projectName?: string;
  snippetId: string;
  snippetService?: SnippetService;
  /** ?locale= 深链；只在对应语言确有工作副本时生效。 */
  initialLocale?: string;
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
  projectName,
  snippetId,
  snippetService,
  initialLocale,
  onBack,
  onOpenDocument,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      snippetService ??
      (demoMode
        ? new FixtureSnippetService()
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
        : new FixtureAssetService(),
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

  const [locale, setLocale] = useState(initialLocale ?? "zh-CN");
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
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!zenMode, false, workspaceRef);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyDiffRev, setHistoryDiffRev] = useState<number | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [approving, setApproving] = useState<number | null>(null);
  const [conflictCompareOpen, setConflictCompareOpen] = useState(false);
  const [conflictServerDraft, setConflictServerDraft] =
    useState<Tagged<CoreSnippetDraft> | null>(null);
  const [conflictComparisonLoading, setConflictComparisonLoading] =
    useState(false);
  const [conflictComparisonError, setConflictComparisonError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [copyFallback, setCopyFallback] = useState(false);
  const [pendingNavConfirm, setPendingNavConfirm] = useState<
    { type: "back" } | { type: "locale"; locale: string } | null
  >(null);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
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
        : new FixtureEditorService(),
    [contractMode],
  );
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  // 块链接深链的定位目标：编辑器滚动到该块并短暂高亮。
  const highlightBlockId = useMemo(
    () => parseBlockId(window.location.hash),
    [snippetId],
  );

  // 语言切换：探测其它候选语言是否已有工作副本。合同（ADR-018）没有
  // 「新增语言变体」操作，所以只能列出实际存在的语言，避免切到必 404 的死路。
  const [otherLocales, setOtherLocales] = useState<string[]>([]);
  const probeOtherLocales = useCallback(
    async (except: string) => {
      const found = await Promise.all(
        LOCALE_CANDIDATES.filter((candidate) => candidate !== except).map(
          async (candidate) => {
            try {
              await service.getSnippetDraft(snippetId, candidate);
              return candidate as string;
            } catch {
              return null;
            }
          },
        ),
      );
      return found.filter((candidate): candidate is string => !!candidate);
    },
    [service, snippetId],
  );
  useEffect(() => {
    let active = true;
    void probeOtherLocales(locale).then((found) => {
      if (active) setOtherLocales(found);
    });
    return () => {
      active = false;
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
      const link = `${window.location.origin}${window.location.pathname}#/project/${encodeURIComponent(
        (projectName ?? projectId).toLowerCase(),
      )}/snippets?${params.toString()}`;
      try {
        await navigator.clipboard.writeText(link);
      } catch {
        // Clipboard API 在非安全上下文不可用：回退到 textarea + execCommand。
        const helper = document.createElement("textarea");
        helper.value = link;
        document.body.appendChild(helper);
        helper.select();
        try {
          document.execCommand("copy");
        } finally {
          helper.remove();
        }
      }
    },
    [demoMode, projectId, projectName, snippetId],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    setLoadErrorStatus(undefined);
    // 404 回退到另一个语言时保持 loading，避免短暂闪出错误页。
    let switchingLocale = false;
    try {
      const identity = await service.getSnippet(snippetId);
      const [draftTagged, displayState, revs, refs] = await Promise.all([
        service.getSnippetDraft(snippetId, locale),
        service.getSnippetDisplayState(snippetId, locale),
        service.listSnippetRevisions(snippetId, locale),
        service.listSnippetReferences(snippetId),
      ]);
      setSnippet(identity.value);
      identityTaggedRef.current = identity.etag;
      setDraft(draftTagged.value);
      setDraftEtag(draftTagged.etag);
      setDisplay(displayState);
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
      setDisplay(await service.getSnippetDisplayState(snippetId, locale));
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
  }, [draft, draftEtag, locale, service, snippetId]);

  const openConflictComparison = useCallback(async () => {
    setConflictCompareOpen(true);
    setConflictComparisonLoading(true);
    setConflictComparisonError("");
    setCopyStatus("");
    setCopyFallback(false);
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

  const writable =
    display?.lifecycle !== "archived" &&
    (saveState !== "error" || retiredAsset) &&
    !busy;

  previewHost.current = createPreviewHost({
    locale,
    projectId,
    assetService,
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
              setNotice("已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销。");
            } else if (res?.error) {
              setNotice(res.error);
            }
          }
        : undefined,
  });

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

  // 批准精确修订：一次性 approvedAt/approvedBy 对；批准指针移动到该修订。
  const approveRevision = useCallback(
    async (revision: number) => {
      setApproving(revision);
      try {
        await service.approveSnippetRevision(
          snippetId,
          locale,
          revision,
          { expectedApprovedRevision: draft?.approvedRevision ?? null },
          identityTaggedRef.current,
          idempotencyKey("snpapprove"),
        );
        setNotice(
          `修订 #${revision} 已批准；批准指针已移动，历史修订与既有消费者引用保持不变。`,
        );
        setHistoryOpen(false);
        await reload();
      } catch (e) {
        const status = (e as { status?: number }).status;
        setNotice(
          status === 409
            ? "批准失败 (409)：该修订已批准或批准基线已变化。"
            : status === 412
              ? "批准失败 (412)：Snippet 标识已变化，请刷新后重试。"
              : e instanceof Error
                ? e.message
                : "批准失败",
        );
      } finally {
        setApproving(null);
      }
    },
    [draft?.approvedRevision, locale, reload, service, snippetId],
  );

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
    void projectId;
    window.location.hash = `/project/airplm/documents?documentId=${documentId}`;
  };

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
  const liveDisplay = display
    ? { ...display, draftDirty: snippetSubmitState.hasUnapprovedChanges }
    : null;
  const previewBody: SnippetBody | null =
    dirty && body ? body : (draft?.body ?? null);
  const hasOpenZenOverlay =
    historyOpen ||
    archiveOpen ||
    submitOpen ||
    conflictCompareOpen ||
    assetPickerRequest !== null ||
    pendingNavConfirm !== null ||
    discardConfirmOpen ||
    overwriteConfirmOpen;

  return (
    <div
      ref={workspaceRef}
      className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-zen-mode={zenMode ? "true" : undefined}
    >
      {/* Editor Action Bar */}
      <div className="editor-actionbar">
        {!zenMode && (
          <>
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
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        {!previewMode && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="撤销"
              title="撤销"
              disabled={!writable || !kdocRef.current?.canUndo()}
              onClick={() => kdocRef.current?.undo()}
            >
              <ConsoleIcon name="undo" size={14} className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="重做"
              title="重做"
              disabled={!writable || !kdocRef.current?.canRedo()}
              onClick={() => kdocRef.current?.redo()}
            >
              <ConsoleIcon name="redo" size={14} className="size-3.5" />
            </Button>
          </>
        )}
        <EditorWidthToggle
          mode={editorWidthMode}
          onModeChange={setEditorWidthMode}
        />
        <EditorZenControls
          zenMode={zenMode}
          onZenModeChange={setZenMode}
          previewMode={previewMode}
          hasOpenOverlay={hasOpenZenOverlay}
        />
        {!zenMode && (
          <span className="editor-toolbar-title">
            《{snippet?.name ?? snippetId}》
          </span>
        )}
        <div className="flex-1" />
        <span
          data-testid="snippet-save-status"
          className="editor-toolbar-status"
        >
          {saveState === "saving" ? (
            <>自动保存中…</>
          ) : saveState === "conflict" ? (
            <span className="text-destructive-surface-foreground font-medium">
              保存冲突；本地输入已保留
            </span>
          ) : saveState === "error" ? (
            <span className="text-destructive-surface-foreground font-medium">
              保存失败；本地输入已保留
            </span>
          ) : dirty ? (
            <>有未保存修改</>
          ) : (
            <>
              ✓ 工作副本已自动保存
              {display?.approvedRevision !== null &&
                ` (基于修订 #${display?.approvedRevision})`}
            </>
          )}
        </span>
        {!zenMode && (
          <>
            {liveDisplay && <StatusChip state={liveDisplay} size="sm" />}
            {availableLocales.length > 1 ? (
              <Select
                value={locale}
                onValueChange={(value) => {
                  if (value === locale) return;
                  if (dirty) {
                    setPendingNavConfirm({ type: "locale", locale: value });
                    return;
                  }
                  setLocale(value);
                }}
              >
                <SelectTrigger
                  aria-label="编辑语言"
                  size="sm"
                  className="w-auto"
                  title="每个语言拥有独立的工作副本与批准指针"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableLocales.map((candidate) => (
                    <SelectItem key={candidate} value={candidate}>
                      {localeLabel(candidate)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span
                className="editor-toolbar-status"
                title="每个语言拥有独立的工作副本与批准指针；复用内容创建时只开启一个语言，合同暂不支持为已有复用内容新增语言变体。"
              >
                <ConsoleIcon
                  name="translate"
                  size={14}
                  className="inline align-[-2px] mr-1"
                />
                {localeLabel(locale)}
              </span>
            )}
            <Button
              variant="ghost"
              size="xs"
              type="button"
              aria-pressed={previewMode}
              onClick={() => setPreviewMode(!previewMode)}
              className="aria-[pressed=true]:bg-accent aria-[pressed=true]:text-accent-foreground"
            >
              <ConsoleIcon name="visibility" size={15} />
              预览
            </Button>
            <Button
              variant={snippetSubmitState.submitReady ? "default" : "outline"}
              size="xs"
              type="button"
              disabled={!snippetSubmitState.submitReady}
              onClick={() => setSubmitOpen(true)}
              title={
                !snippetSubmitState.canSubmit
                  ? "当前状态不可提交审核"
                  : !snippetSubmitState.hasUnapprovedChanges &&
                      approvedRevision !== null
                    ? `当前内容与已批准修订 #${approvedRevision} 一致，修改后可再次提交审核`
                    : snippetSubmitState.matchesLatestPendingRevision &&
                        latestRevisionObj
                      ? `当前内容已冻结为待批准修订 #${latestRevisionObj.revision}，请在「历史修订」中批准，或修改内容后重新提交`
                      : "将当前工作副本冻结为不可变修订"
              }
            >
              <ConsoleIcon name="send" size={15} />
              提交审核
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(!historyOpen)}
              className="aria-[expanded=true]:bg-accent aria-[expanded=true]:text-accent-foreground"
            >
              <ConsoleIcon name="history" size={15} />
              历史修订
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              disabled={display?.lifecycle === "archived"}
              onClick={() => setArchiveOpen(true)}
              title={
                display?.lifecycle === "archived"
                  ? "已归档：写路径已冻结"
                  : "归档后单向冻结全部写路径"
              }
              aria-label="归档此复用内容"
            >
              <ConsoleIcon name="archive" size={15} />
            </Button>
            <EditorPropertiesToggle panel={properties} />
          </>
        )}
      </div>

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
            className={`editor-page mx-auto ${getEditorPageWidthClass(editorWidthMode)} py-6`}
          >
            <div className="flex items-center gap-2 mb-3 text-[11px] text-muted-foreground flex-wrap">
              <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border">
                可复用片段 (Block Snippet)
              </span>
              <span>
                {approvedRevision !== null
                  ? `批准基线：修订 #${approvedRevision}`
                  : "批准基线：无（尚未批准）"}
              </span>
              {approvedRevision !== null &&
                (snippetSubmitState.hasUnapprovedChanges ? (
                  <StatusBadge
                    tone="warning"
                    data-testid="snippet-unapproved-changes-badge"
                  >
                    有未提审修改
                  </StatusBadge>
                ) : (
                  <StatusBadge
                    tone="neutral"
                    variant="outline"
                    data-testid="snippet-approved-synced-badge"
                  >
                    已同步
                  </StatusBadge>
                ))}
              {latestRevisionObj && latestRevisionObj.approvedAt === null && (
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="h-auto px-0.5 py-0 text-[11px] font-medium text-primary hover:bg-transparent hover:underline"
                >
                  待批准修订 #{latestRevisionObj.revision} (查看历史)
                </Button>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mb-4">
              保存仅更新当前语言工作副本，不生成修订；「提交审核」冻结为不可变修订；消费者引用固定精确已批准修订，升级仅在消费者草稿显式进行。
            </p>
            {previewMode ? (
              <div className="border border-border rounded-lg p-4 bg-muted/40">
                <div className="text-[11px] font-semibold text-muted-foreground mb-2">
                  {dirty
                    ? "预览：当前编辑内容（未保存草稿）"
                    : display?.approvedRevision !== null && !display?.draftDirty
                      ? `预览：不可变修订 #${display?.approvedRevision}`
                      : "预览：当前工作副本"}
                </div>
                {previewBody && (
                  <SnippetBodyPreview
                    body={previewBody}
                    imageDisplay={imageDisplay}
                    attachmentDisplay={attachmentDisplay}
                    previewHost={previewHost}
                  />
                )}
              </div>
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
        <EditorProperties panel={properties} title="属性检查器">
          <section>
            <h3 className="editor-properties-label mb-2">基础属性</h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-start justify-between gap-3">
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
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">最新已批准修订</dt>
                <dd className="text-foreground font-medium">
                  {display?.latestApprovedRevision !== null
                    ? `#${display?.latestApprovedRevision}`
                    : "无"}
                </dd>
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
                <div className="text-[11px] text-muted-foreground">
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
                      className={`p-2 rounded-md border text-[11px] space-y-1 ${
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
                      <div className="text-[11px] text-muted-foreground">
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
                          className="h-auto px-0 text-[11px]"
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
            <p className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
              升级只修改消费者文档的工作副本并需重新提审；已批准修订与既有发布制品不被追写。
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="editor-properties-label">操作</h3>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="w-full"
            >
              <ConsoleIcon name="history" size={15} />
              查看修订历史 {latestRevision > 0 && `(#1 ~ #${latestRevision})`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={display?.lifecycle === "archived"}
              onClick={() => setArchiveOpen(true)}
              className="w-full"
            >
              <ConsoleIcon name="archive" size={15} />
              归档此复用内容
            </Button>
          </section>
        </EditorProperties>
      </div>

      {/* Revision history panel */}
      {historyOpen && (
        <ModalDialog
          label="修订历史与批准"
          title={`修订历史与批准（${locale}）`}
          layout="panel"
          size="3xl"
          onClose={() => {
            setHistoryOpen(false);
            setHistoryDiffRev(null);
          }}
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                批准选择一个精确已存在的修订；批准指针移动后既有消费者引用保持其原固定修订，绝不静默升级。
              </span>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setHistoryOpen(false);
                  setHistoryDiffRev(null);
                }}
              >
                关闭
              </Button>
            </div>
          }
        >
          {revisions.length === 0 ? (
            <AsyncState
              state="empty"
              variant="compact"
              title="尚无任何修订"
              description="编辑草稿后点击「提交审核」冻结第一个不可变修订。"
            />
          ) : (
            (() => {
              const sorted = [...revisions].sort(
                (a, b) => b.revision - a.revision,
              );
              return sorted.map((rev, idx) => {
                const isCurrentPointer =
                  display?.approvedRevision === rev.revision;
                const canApprove =
                  rev.approvedAt === null && display?.lifecycle !== "archived";
                const prevRev =
                  idx + 1 < sorted.length ? sorted[idx + 1] : null;
                const showingDiff = historyDiffRev === rev.revision;
                const parsedCurrent = (() => {
                  try {
                    return kdocToTiptap(rev.body);
                  } catch {
                    return null;
                  }
                })();
                const parsedPrev = (() => {
                  if (!prevRev) return null;
                  try {
                    return kdocToTiptap(prevRev.body);
                  } catch {
                    return null;
                  }
                })();
                return (
                  <div
                    key={rev.revision}
                    className={`rounded-lg border p-3 space-y-2 ${
                      isCurrentPointer
                        ? "border-success-border bg-success-surface/35"
                        : "border-border bg-card"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                        <span>修订 #{rev.revision}</span>
                        {isCurrentPointer && (
                          <StatusBadge tone="success">当前批准指针</StatusBadge>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-muted-foreground">
                          {rev.approvedAt
                            ? `已批准 · ${new Date(rev.approvedAt).toLocaleString("zh-CN")} · ${rev.approvedBy}`
                            : "未批准"}
                        </span>
                        <Button
                          variant="outline"
                          size="xs"
                          type="button"
                          aria-pressed={showingDiff}
                          onClick={() =>
                            setHistoryDiffRev(showingDiff ? null : rev.revision)
                          }
                        >
                          {showingDiff ? "查看只读全文" : "对比差异"}
                        </Button>
                      </div>
                    </div>
                    {showingDiff ? (
                      <div className="border border-border rounded-md p-2.5 bg-muted/20">
                        {parsedCurrent?.ok ? (
                          <KdocDiffView
                            left={{
                              label: prevRev
                                ? `修订 #${prevRev.revision}`
                                : "初始基线",
                              blocks: (parsedPrev?.ok
                                ? (parsedPrev.value.content ?? [])
                                : []) as JSONContent[],
                            }}
                            right={{
                              label: `修订 #${rev.revision}`,
                              blocks: (parsedCurrent.value.content ??
                                []) as JSONContent[],
                            }}
                            defaultViewMode="unified"
                            previewHost={previewHost}
                            emptyCopy="与上一修订内容相同。"
                          />
                        ) : (
                          <Alert variant="destructive">
                            <AlertDescription className="text-xs">
                              无法将修订正文转换为编辑视图以对比差异。
                            </AlertDescription>
                          </Alert>
                        )}
                      </div>
                    ) : (
                      <div
                        className="border border-border rounded-md p-2 bg-muted/20 max-h-40 overflow-y-auto"
                        tabIndex={0}
                        role="group"
                        aria-label={`修订 #${rev.revision} 只读内容滚动区`}
                      >
                        <SnippetBodyPreview
                          body={rev.body}
                          ariaLabel={`修订 #${rev.revision} 内容预览`}
                          imageDisplay={imageDisplay}
                          attachmentDisplay={attachmentDisplay}
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] text-muted-foreground">
                        创建于 {new Date(rev.createdAt).toLocaleString("zh-CN")}
                        ；修订一经创建不可修改
                      </span>
                      {canApprove && (
                        <Button
                          variant="default"
                          size="xs"
                          type="button"
                          disabled={approving !== null}
                          onClick={() => void approveRevision(rev.revision)}
                        >
                          {approving === rev.revision
                            ? "批准中…"
                            : `批准此修订 (#${rev.revision})`}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              });
            })()
          )}
        </ModalDialog>
      )}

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
            <ModalDialog
              label="当前草稿已更新，本地输入已保留"
              title={`当前草稿已更新，本地输入已保留（${locale}）`}
              description="自动保存已暂停。仅比较同一复用内容、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。"
              layout="panel"
              size="4xl"
              onClose={() => setConflictCompareOpen(false)}
              footer={
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
                    disabled={busy}
                    onClick={() => setDiscardConfirmOpen(true)}
                  >
                    重新加载服务器草稿
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(localJSON);
                        setCopyStatus("本地完整草稿已复制");
                      } catch {
                        setCopyFallback(true);
                        setCopyStatus("复制不可用，请选择下方完整草稿手动复制");
                      }
                    }}
                  >
                    复制本地内容
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setConflictCompareOpen(false)}
                  >
                    返回编辑器（保留本地内容）
                  </Button>
                  {sameBasis && (
                    <Button
                      type="button"
                      variant="default"
                      disabled={busy || display?.lifecycle === "archived"}
                      onClick={() => setOverwriteConfirmOpen(true)}
                    >
                      已核对，用本地内容替换服务器草稿
                    </Button>
                  )}
                </div>
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone="accent"
                  className="comparison-basis whitespace-normal text-left"
                >
                  同一 Snippet · 语言 {locale} · 本地批准基准：
                  {draft?.approvedRevision ?? "无"} · 服务器批准基准：
                  {serverDraft
                    ? (serverDraft.approvedRevision ?? "无")
                    : "待读取"}
                </StatusBadge>
              </div>

              {conflictComparisonLoading && (
                <AsyncState
                  state="loading"
                  variant="compact"
                  loadingLabel="正在读取服务器最新草稿…"
                />
              )}

              {conflictComparisonError && (
                <Alert variant="destructive" role="alert">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{conflictComparisonError}</AlertDescription>
                </Alert>
              )}

              {serverDraft && !sameBasis && (
                <Alert
                  variant="warning"
                  role="alert"
                  className="comparison-warning"
                >
                  <ConsoleIcon name="warning" size={16} />
                  <AlertDescription>
                    批准基准已变化，禁止同基准差异比较或自动合并。请复制本地输入后人工核对；未更换保存基准。
                  </AlertDescription>
                </Alert>
              )}

              {serverDraft && sameBasis && (
                <>
                  <div className="comparison-grid">
                    <section className="comparison-card comparison-local">
                      <div className="text-[11px] font-semibold mb-1">
                        ● 本地未保存修改
                      </div>
                      <div className="text-xs">
                        本地批准基准：{draft?.approvedRevision ?? "无"}
                      </div>
                    </section>
                    <section className="comparison-card comparison-server">
                      <div className="text-[11px] font-semibold mb-1">
                        ● 服务器最新草稿（ETag{" "}
                        {conflictServerDraft?.etag.slice(0, 18)}…）
                      </div>
                      <div className="text-xs">
                        服务器批准基准：{serverDraft.approvedRevision ?? "无"}
                      </div>
                    </section>
                  </div>
                  {localParsed?.ok && serverParsed?.ok ? (
                    <KdocDiffView
                      left={{
                        label: "当前草稿",
                        blocks: (localParsed.value.content ??
                          []) as JSONContent[],
                      }}
                      right={{
                        label: "服务器最新草稿",
                        blocks: (serverParsed.value.content ??
                          []) as JSONContent[],
                      }}
                      defaultViewMode="unified"
                      previewHost={previewHost}
                      emptyCopy="本地内容与服务器草稿相同，可核对后保存以确认当前基准。"
                    />
                  ) : (
                    <Alert
                      variant="warning"
                      role="alert"
                      className="comparison-warning"
                    >
                      <ConsoleIcon name="warning" size={16} />
                      <AlertDescription>
                        正文结构无法转换为编辑视图，请复制本地完整草稿人工核对。
                      </AlertDescription>
                    </Alert>
                  )}
                </>
              )}

              <Alert
                variant="warning"
                role="status"
                className="comparison-warning"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription>
                  重新加载服务器草稿会丢弃本地未保存修改，需再次确认；保存工作副本不会生成修订。
                </AlertDescription>
              </Alert>

              {copyStatus && (
                <p role="status" className="text-xs text-muted-foreground">
                  {copyStatus}
                </p>
              )}

              {copyFallback && (
                <Textarea
                  aria-label="手动复制完整本地草稿"
                  readOnly
                  value={localJSON}
                  onFocus={(e) => e.currentTarget.select()}
                  className="h-36 font-mono text-xs"
                />
              )}
            </ModalDialog>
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
  );
  return (
    <div className="snippet-editor">
      <KdocEditor
        ref={ref}
        {...(real && inlineLinks.editorProps)}
        value={initialContent}
        editable={editable}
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
