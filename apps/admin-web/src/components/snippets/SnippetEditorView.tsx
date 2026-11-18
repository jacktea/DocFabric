import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import { hasRetiredAssetIssue } from "../../services/http.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { ModalDialog } from "../patterns/ModalDialog.tsx";
import { Button } from "@docfabric/ui/components/button";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { errorStatus } from "../common/listStates.ts";
import { KdocEditor } from "@docfabric/kdoc-editor";
import { useInlineDocumentLinks } from "../editor/useInlineDocumentLinks.tsx";
import { HttpEditorService } from "../../services/editorService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createImageDisplayRef,
  createAttachmentDisplayRef,
} from "@docfabric/kdoc-editor/core";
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
import "@docfabric/kdoc-editor/styles.css";

const resolveDocumentTitle = (documentId: string): string | null =>
  FIXTURE_DOCUMENTS.find((d) => d.id === documentId)?.title ?? null;

const idempotencyKey = (prefix: string) =>
  `${prefix}-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;

interface SnippetEditorViewProps {
  projectId: string;
  snippetId: string;
  snippetService?: SnippetService;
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

  const [locale, setLocale] = useState("zh-CN");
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
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">(
    "saved",
  );
  const [busy, setBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const properties = useEditorProperties();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [approving, setApproving] = useState<number | null>(null);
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

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    setLoadErrorStatus(undefined);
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
      setReloadToken((t) => t + 1);
    } catch (e) {
      setLoadErrorStatus(errorStatus(e));
      setError(
        e instanceof Error && (e as { status?: number }).status === 404
          ? `该语言 (${locale}) 尚无工作副本；Snippet 创建时仅开启一个 Locale，其余语言后续开放。`
          : e instanceof Error
            ? e.message
            : "加载失败",
      );
    } finally {
      setLoading(false);
    }
  }, [service, snippetId, locale]);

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
      setDisplay(await service.getSnippetDisplayState(snippetId, locale));
      return saved.value;
    } catch (e) {
      setSaveState("error");
      setRetiredAsset(hasRetiredAssetIssue((e as { body?: unknown }).body));
      const status = (e as { status?: number }).status;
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

  // Debounced autosave; 保存 WorkingCopy 不生成 Revision。
  useEffect(() => {
    if (!dirty || saveState === "error" || busy) return;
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
      <div className="flex-1 flex flex-col bg-white">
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

  const latestRevision = revisions.reduce(
    (max, r) => Math.max(max, r.revision),
    0,
  );
  const previewBody: SnippetBody | null =
    dirty && body ? body : (draft?.body ?? null);

  return (
    <div className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
      {/* Editor Action Bar */}
      <div className="editor-actionbar">
        <Button
          variant="ghost"
          size="xs"
          type="button"
          onClick={onBack}
          className="editor-action"
        >
          <ConsoleIcon name="arrow_back" size={16} />
          返回复用内容列表
        </Button>
        <span className="editor-toolbar-title">
          《{snippet?.name ?? snippetId}》
        </span>
        <span
          data-testid="snippet-save-status"
          className="editor-toolbar-status"
        >
          {saveState === "saving" ? (
            <>自动保存中…</>
          ) : saveState === "error" ? (
            <span className="text-rose-600">保存失败；本地输入已保留</span>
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
        {display && <StatusChip state={display} size="sm" />}
        <Select
          value={locale}
          onValueChange={(value) => {
            if (
              dirty &&
              !window.confirm("切换语言将离开当前未保存草稿，确定继续？")
            )
              return;
            setLocale(value);
          }}
        >
          <SelectTrigger
            aria-label="编辑语言"
            size="sm"
            className="editor-action-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="zh-CN">简体中文 (zh-CN)</SelectItem>
            <SelectItem value="en-US">English (en-US)</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Button
          type="button"
          aria-pressed={previewMode}
          onClick={() => setPreviewMode(!previewMode)}
          className="editor-action"
        >
          <ConsoleIcon name="visibility" size={15} />
          预览
        </Button>
        <Button
          type="button"
          disabled={!writable}
          onClick={() => setSubmitOpen(true)}
          className="editor-primary"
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
          className="editor-action"
        >
          <ConsoleIcon name="history" size={15} />
          历史修订
        </Button>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          disabled={display?.lifecycle === "archived"}
          onClick={() => setArchiveOpen(true)}
          title={
            display?.lifecycle === "archived"
              ? "已归档：写路径已冻结"
              : "归档后单向冻结全部写路径"
          }
          className="editor-action"
          aria-label="归档此复用内容"
        >
          <ConsoleIcon name="archive" size={15} />
        </Button>
        <EditorPropertiesToggle panel={properties} />
      </div>

      {notice && (
        <div
          role="status"
          className="mx-4 mt-2 text-xs text-brand-900 bg-brand-50 border border-brand-200 rounded-md px-3 py-2 flex items-start justify-between gap-3"
        >
          <span>{notice}</span>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            className="text-slate-400 hover:text-slate-600"
            onClick={() => setNotice("")}
            aria-label="关闭提示"
          >
            <ConsoleIcon name="close" size={15} />
          </Button>
        </div>
      )}
      {invalidContent && (
        <div
          role="alert"
          className="mx-4 mt-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2"
        >
          {invalidContent}
        </div>
      )}

      <div className="editor-columns flex min-h-0 flex-1 overflow-hidden">
        {/* Editor canvas */}
        <div className="editor-canvas flex-1 overflow-y-auto min-w-0">
          <div className="max-w-3xl mx-auto px-4 py-6 md:px-8">
            <div className="flex items-center gap-2 mb-3 text-[11px] text-slate-500 flex-wrap">
              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 font-medium">
                可: {display?.typeLabel ?? "富文本"} 模块
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                可复用片段 (Block Snippet)
              </span>
              <span>
                {display?.approvedRevision !== null
                  ? `批准基线：修订 #${display?.approvedRevision}`
                  : "批准基线：无（尚未批准）"}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mb-4">
              保存仅更新当前语言工作副本，不生成修订；「提交审核」冻结为不可变修订；消费者引用固定精确已批准修订，升级仅在消费者草稿显式进行。
            </p>
            {previewMode ? (
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                <div className="text-[11px] font-semibold text-slate-500 mb-2">
                  {dirty
                    ? "预览：当前编辑内容（未保存草稿）"
                    : display?.approvedRevision !== null && !display?.draftDirty
                      ? `预览：不可变修订 #${display?.approvedRevision}`
                      : "预览：当前工作副本"}
                </div>
                {previewBody && <SnippetBodyPreview body={previewBody} />}
              </div>
            ) : draft ? (
              <SnippetEditorSurface
                key={reloadToken}
                draft={draft}
                projectId={projectId}
                real={contractMode}
                editable={writable && !previewMode}
                onBodyChange={handleBodyChange}
              />
            ) : null}
          </div>
        </div>

        {/* Properties Inspector */}
        <EditorProperties panel={properties} title="属性检查器">
          <section>
            <h3 className="editor-properties-label mb-2">基础属性</h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">类型</dt>
                <dd className="text-slate-800 font-medium">
                  {display?.typeLabel ?? "—"}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">生命周期</dt>
                <dd className="text-slate-800 font-medium">
                  {display?.lifecycle === "archived"
                    ? "已归档（写冻结）"
                    : "使用中"}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">当前编辑语言</dt>
                <dd className="text-slate-800 font-medium">{locale}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">最新已批准修订</dt>
                <dd className="text-slate-800 font-medium">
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
                <div className="text-[11px] text-slate-400">暂无消费者引用</div>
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
                          ? "border-amber-300 bg-amber-50/70"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-slate-700 truncate">
                          {title ?? ref.documentId}
                        </span>
                        {upgrade?.state === "frozen" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-slate-200 text-slate-600 flex-shrink-0">
                            #{upgrade.revision} 已固化
                          </span>
                        )}
                        {upgrade?.state === "current" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 flex-shrink-0">
                            #{upgrade.revision} 固化
                          </span>
                        )}
                        {upgrade?.state === "upgradable" && (
                          <span className="text-[11px] px-1 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-medium flex-shrink-0">
                            #{upgrade.fromRevision} 待升级（可用 #
                            {upgrade.toRevision}）
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {ref.source === "working_copy"
                          ? "消费者工作副本"
                          : `消费者不可变修订 #${ref.revision}`}{" "}
                        · {ref.locale}
                      </div>
                      {upgrade?.state === "upgradable" && (
                        <Button
                          variant="ghost"
                          size="xs"
                          type="button"
                          className="text-[11px] text-brand-700 hover:underline"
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
            <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
              升级只修改消费者文档的工作副本并需重新提审；已批准修订与既有发布制品不被追写。
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="editor-properties-label">操作</h3>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="w-full h-8 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium flex items-center justify-center gap-1.5"
            >
              <ConsoleIcon name="history" size={15} />
              查看修订历史 {latestRevision > 0 && `(#1 ~ #${latestRevision})`}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={display?.lifecycle === "archived"}
              onClick={() => setArchiveOpen(true)}
              className="w-full h-8 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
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
          onClose={() => setHistoryOpen(false)}
          panelClassName="w-full max-w-2xl max-h-[85vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between flex-shrink-0">
            <h3 className="font-semibold text-slate-800 text-sm">
              修订历史与批准（{locale}）
            </h3>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="text-slate-400 hover:text-slate-600"
              aria-label="关闭修订历史"
            >
              <ConsoleIcon name="close" size={18} />
            </Button>
          </div>
          <div className="overflow-y-auto p-4 space-y-3">
            {revisions.length === 0 ? (
              <div className="text-xs text-slate-400 italic text-center py-6">
                尚无任何修订；编辑草稿后点击「提交审核」冻结第一个不可变修订。
              </div>
            ) : (
              [...revisions]
                .sort((a, b) => b.revision - a.revision)
                .map((rev) => {
                  const isCurrentPointer =
                    display?.approvedRevision === rev.revision;
                  const canApprove =
                    rev.approvedAt === null &&
                    display?.lifecycle !== "archived";
                  return (
                    <div
                      key={rev.revision}
                      className={`rounded-lg border p-3 space-y-2 ${
                        isCurrentPointer
                          ? "border-emerald-300 bg-emerald-50/40"
                          : "border-slate-200"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">
                          修订 #{rev.revision}
                          {isCurrentPointer && (
                            <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200">
                              当前批准指针
                            </span>
                          )}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {rev.approvedAt
                            ? `已批准 · ${new Date(rev.approvedAt).toLocaleString("zh-CN")} · ${rev.approvedBy}`
                            : "未批准"}
                        </span>
                      </div>
                      <div className="border border-slate-100 rounded-md p-2 bg-slate-50/50 max-h-40 overflow-y-auto">
                        <SnippetBodyPreview
                          body={rev.body}
                          ariaLabel={`修订 #${rev.revision} 内容预览`}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-slate-400">
                          创建于{" "}
                          {new Date(rev.createdAt).toLocaleString("zh-CN")}
                          ；修订一经创建不可修改
                        </span>
                        {canApprove && (
                          <Button
                            variant="ghost"
                            size="xs"
                            type="button"
                            disabled={approving !== null}
                            onClick={() => void approveRevision(rev.revision)}
                            className="h-7 px-3 rounded-md bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-semibold disabled:opacity-40"
                          >
                            {approving === rev.revision
                              ? "批准中…"
                              : `批准此修订 (#${rev.revision})`}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
            )}
          </div>
          <div className="px-5 py-3 border-t border-slate-100 text-[10px] text-slate-400 flex-shrink-0">
            批准选择一个精确已存在的修订；批准指针移动后既有消费者引用保持其原固定修订，绝不静默升级。
          </div>
        </ModalDialog>
      )}

      {/* Submit-for-review confirmation */}
      {submitOpen && (
        <ModalDialog label="提交审核确认" onClose={() => setSubmitOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              提交审核：冻结不可变修订
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>
              将把当前工作副本冻结为
              {locale} 的不可变修订（编号 max+1）。冻结不等于批准：
              批准需在修订历史中显式选择。
            </p>
            <p className="text-[11px] text-slate-400">
              消费者文档引用的既有已批准修订保持不变；升级引用只在消费者草稿显式进行。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setSubmitOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
                className="h-8 px-3.5 rounded-md bg-brand-600 hover:bg-brand-700 text-white font-semibold disabled:opacity-40"
              >
                冻结为新修订
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}

      {/* Archive confirmation */}
      {archiveOpen && (
        <ModalDialog label="归档确认" onClose={() => setArchiveOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              归档此复用内容（单向操作）
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>
              归档后该 Snippet 在所有语言下的草稿保存、修订冻结与批准将被冻结；
              既有精确已批准引用仍可正常读取，已发布内容不受影响。归档不可撤销。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setArchiveOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => void archiveSnippet()}
                disabled={busy}
                className="h-8 px-3.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-40"
              >
                确认归档
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}
    </div>
  );
};

/**
 * Tiptap surface mounted only after the exact WorkingCopy has loaded; creating
 * the editor against a not-yet-loaded body would seed an id-less empty
 * paragraph and fail closed at the KDoc boundary.
 */
const SnippetEditorSurface: React.FC<{
  draft: CoreSnippetDraft;
  projectId: string;
  real: boolean;
  editable: boolean;
  onBodyChange: (body: SnippetBody | null, invalid: string) => void;
}> = ({ draft, projectId, real, editable, onBodyChange }) => {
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
  const { imageDisplay, attachmentDisplay } = useMemo(() => {
    const assets = real
      ? new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)
      : new FixtureAssetService();
    return {
      imageDisplay: createImageDisplayRef(assets),
      attachmentDisplay: createAttachmentDisplayRef(assets),
    };
  }, [real]);
  const previewHost = useRef(null);
  return (
    <div className="snippet-editor">
      <KdocEditor
        {...(real && inlineLinks.editorProps)}
        value={initialContent}
        editable={editable}
        className="relative"
        ariaLabel="片段正文"
        locale={draft.locale}
        imageDisplay={imageDisplay}
        attachmentDisplay={attachmentDisplay}
        previewHost={previewHost}
        chrome={{
          blockRail: false,
          blockMenu: false,
          slashMenu: false,
          drag: false,
          toc: false,
        }}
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
};
