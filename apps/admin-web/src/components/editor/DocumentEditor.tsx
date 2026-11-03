import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  filterSlashItems,
  moveSlashIndex,
  slashQueryFromParagraph,
} from "../../editor/slashMenu.ts";
import { bubbleView } from "../../editor/bubbleContext.ts";
import { insertRangeAt, slashInsertTarget } from "../../editor/insertAnchor.ts";
import { undo, redo } from "@tiptap/pm/history";
import {
  tableMetrics,
  insertTableRowAbove,
  insertTableRowBelow,
  insertTableColumnBefore,
  insertTableColumnAfter,
  deleteTableRow,
  deleteTableColumn,
  removeTable,
  toggleTableHeaderRow,
  moveTableRowUp,
  moveTableRowDown,
  mergeTableCells,
  splitTableCells,
  canMergeTableCells,
  canSplitTableCells,
  setCellBackground,
  currentCellBackground,
  type EditorCommand,
} from "../../editor/tableCommands.ts";
import {
  describeUploadFailure,
  fileToCreateAssetInput,
  validateUploadFile,
} from "../../editor/imageUpload.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { EditorSession } from "../../editor/editorSession.ts";
import {
  createEditorExtensions,
  editorJSON,
  contentForEditor,
  insertKinds,
  blockContent,
  newBlockId,
  fontSizeOptions,
  textColors,
} from "../../editor/extensions.ts";
import {
  blockAlignLabels,
  blockAlignOf,
  blockAligns,
  changeIndent,
  MAX_INDENT,
  normalizeIndent,
  setAlign,
  type BlockAlign,
} from "../../editor/blockFormat.ts";
import { createImageDisplayRef } from "../../editor/imageDisplay.ts";
import {
  imageAlignAttr,
  imageAlignLabels,
  imageAlignOf,
  imageAligns,
  type ImageAlign,
} from "../../editor/imageResize.ts";
import {
  createAttachmentDisplayRef,
  downloadAssetContent,
} from "../../editor/attachmentDisplay.ts";
import type { AttachmentActions } from "../../editor/attachmentNodeView.ts";
import {
  beginBlockDrag,
  dragBlockRange,
  endBlockDrag,
} from "../../editor/dragReorder.ts";
import {
  convertBlock,
  isConvertibleBlock,
  type BlockConvertTarget,
} from "../../editor/blockTransform.ts";
import { buildBlockLink, parseBlockId } from "../../editor/blockLink.ts";
import { blockHighlightKey } from "../../editor/blockHighlight.ts";
import {
  HttpEditorService,
  type EditorService,
  type Revision,
  type SaveDraft,
} from "../../services/editorService.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import { EditorDialog } from "./EditorDialog.tsx";
import { DraftComparison } from "./DraftComparison.tsx";
import { RevisionReview } from "./RevisionReview.tsx";
import { reviewViewFromHash, type ReviewViewMode } from "./revisionFullText.ts";
import {
  AssetPickerModal,
  type AssetPickerResult,
} from "../assets/AssetPickerModal.tsx";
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
import {
  DraftRecoveryStore,
  recoveryScope,
} from "../../editor/draftRecovery.ts";
import { exitPreviewHash, parsePreviewMode } from "../../editor/previewMode.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import "./editor.css";

const stateNames = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};
const actionClass = "editor-action";

/**
 * 表格结构操作按钮组（P2-T024 能力、P2-T028 起被 contextual toolbar 与
 * 表格气泡共用一处渲染，防分叉）。命令基座 @tiptap/pm/tables；行列数下限
 * 守护在 tableCommands 内（单行/单列删除返回 false → 按钮禁用）。
 */
function TableActions({
  editor,
  onDone,
}: {
  editor: Editor;
  onDone: () => void;
}) {
  const metrics = tableMetrics(editor.state);
  const run = (command: EditorCommand) => {
    if (command(editor)) onDone();
  };
  return (
    <div
      className="flex items-center space-x-1.5"
      role="group"
      aria-label="表格操作"
      data-testid="table-toolbar"
    >
      <button
        className={actionClass}
        title="在上方插入行"
        onClick={() => run(insertTableRowAbove)}
      >
        ↑行
      </button>
      <button
        className={actionClass}
        title="在下方插入行"
        onClick={() => run(insertTableRowBelow)}
      >
        ↓行
      </button>
      <button
        className={actionClass}
        title="在左侧插入列"
        onClick={() => run(insertTableColumnBefore)}
      >
        ←列
      </button>
      <button
        className={actionClass}
        title="在右侧插入列"
        onClick={() => run(insertTableColumnAfter)}
      >
        →列
      </button>
      <button
        className={actionClass}
        title="上移当前行"
        onClick={() => run(moveTableRowUp)}
      >
        行上移
      </button>
      <button
        className={actionClass}
        title="下移当前行"
        onClick={() => run(moveTableRowDown)}
      >
        行下移
      </button>
      <button
        className={actionClass}
        title="删除当前行"
        disabled={!metrics || metrics.rows <= 1}
        onClick={() => run(deleteTableRow)}
      >
        删行
      </button>
      <button
        className={actionClass}
        title="删除当前列"
        disabled={!metrics || metrics.cols <= 1}
        onClick={() => run(deleteTableColumn)}
      >
        删列
      </button>
      <button
        className={actionClass}
        title="切换首行表头（tableCell ↔ tableHeader）"
        onClick={() => run(toggleTableHeaderRow)}
      >
        {metrics?.headerRow ? "取消表头行" : "设为表头行"}
      </button>
      <button
        className={actionClass}
        title="合并选区单元格（P2-T031，colspan/rowspan 已是 KDoc 合法 attrs）"
        disabled={!metrics || !canMergeTableCells(editor.state)}
        onClick={() => run(mergeTableCells)}
      >
        合并
      </button>
      <button
        className={actionClass}
        title="拆分合并态单元格"
        disabled={!metrics || !canSplitTableCells(editor.state)}
        onClick={() => run(splitTableCells)}
      >
        拆分
      </button>
      <button
        className={`${actionClass} editor-danger`}
        title="删除整个表格"
        onClick={() => run(removeTable)}
      >
        删表
      </button>
    </div>
  );
}

/**
 * Geometry of one top-level block relative to the `.editor-page` box. The
 * floating handle, insert/block menu, contextual toolbar and bubble are all
 * anchored with these numbers; nothing is inserted into the document flow, so
 * showing them never shifts the text under the pointer.
 */
interface BlockBox {
  pos: number;
  id: string | null;
  top: number;
  left: number;
  width: number;
  height: number;
  /** Offset from the block top to the centre of its first line box. */
  line: number;
}
const HANDLE_SIZE = 24;
/** Horizontal distance from a block's left edge back to the handle's left edge. */
const HANDLE_OFFSET = 48;

function measureBlock(
  editor: Editor,
  page: HTMLElement,
  pos: number,
): BlockBox | null {
  const node = editor.state.doc.nodeAt(pos);
  const dom = editor.view.nodeDOM(pos);
  // The Tiptap React binding may create the view before EditorContent mounts
  // it; rect reads on an unattached DOM are all zeros and would park the
  // floating layer off-screen, so never measure until it is connected.
  if (
    !node ||
    !(dom instanceof HTMLElement) ||
    !editor.view.dom.isConnected ||
    !page.isConnected
  )
    return null;
  const pageRect = page.getBoundingClientRect();
  const rect = dom.getBoundingClientRect();
  // Lists and tables carry their first line inside a descendant box; measure
  // that one so the handle lines up with the text, not the container border.
  const probe = dom.matches("table, ul, ol")
    ? (dom.querySelector("td, th, li") ?? dom)
    : dom;
  const probeRect = probe.getBoundingClientRect();
  const style = getComputedStyle(probe);
  const lineHeight = parseFloat(style.lineHeight);
  const inset =
    (parseFloat(style.paddingTop) || 0) +
    (parseFloat(style.borderTopWidth) || 0);
  const line = Number.isFinite(lineHeight)
    ? Math.min(lineHeight, probeRect.height)
    : probeRect.height;
  return {
    pos,
    id: node.attrs.id ?? null,
    top: rect.top - pageRect.top,
    left: rect.left - pageRect.left,
    width: rect.width,
    height: rect.height,
    line: probeRect.top - rect.top + inset + line / 2,
  };
}

function sameBlock(a: BlockBox | null, b: BlockBox | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.pos === b.pos &&
      a.id === b.id &&
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height &&
      a.line === b.line)
  );
}

/** Top-level block that owns the current selection. */
function selectionBlockPos(editor: Editor): number {
  const { $from } = editor.state.selection;
  return $from.depth > 0 ? $from.before(1) : $from.pos;
}

/** Top-level block nearest to a viewport Y, or null when the pointer is outside the body. */
function blockPosAtY(editor: Editor, clientY: number): number | null {
  let bestPos: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  editor.state.doc.forEach((_node, offset) => {
    const dom = editor.view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    const distance =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPos = offset;
    }
  });
  return bestDistance <= 24 ? bestPos : null;
}
export function DocumentEditor({
  documentId,
  locale = "zh-CN",
  context,
  projectId,
  demo = false,
  scenario = "",
  onSelectLocale,
}: {
  documentId: string;
  locale?: string;
  context?: string | null;
  projectId: string;
  demo?: boolean;
  scenario?: string;
  onSelectLocale?: (locale: string) => void;
}) {
  const { connection, connect } = useCoreConnection();
  // The URL demo journey only applies until a real Core connection exists;
  // connecting is app-wide, so the editor follows the shared credential.
  const demoMode = demo && connection === null;
  const service = useMemo<EditorService>(
    () =>
      demoMode
        ? new FixtureEditorService(scenario)
        : new HttpEditorService(
            coreBaseUrl(connection),
            connection?.token ?? "",
          ),
    [demoMode, scenario, connection],
  );
  // S3: the picker must use the SAME connection as the editor in real mode,
  // otherwise a fixture assetId could be written into a real KDoc.
  const assetService = useMemo<AssetService>(
    () =>
      demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, connection],
  );
  const snippetService = useMemo<SnippetService>(
    () =>
      demoMode
        ? new FixtureSnippetService()
        : new HttpSnippetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, connection],
  );
  const [session, setSession] = useState<EditorSession | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [connectOpen, setConnectOpen] = useState(false);
  const [currentLocale, setCurrentLocale] = useState(locale);

  useEffect(() => {
    setCurrentLocale(locale);
  }, [locale]);

  const switchLocale = useCallback(
    (newLocale: string) => {
      if (newLocale === currentLocale) return;
      if (
        session &&
        (session.dirty || session.busy || session.pendingOperation) &&
        !confirm("切换语言将离开当前未保存草稿，确定继续？")
      )
        return;
      setCurrentLocale(newLocale);
      onSelectLocale?.(newLocale);
    },
    [currentLocale, onSelectLocale, session],
  );

  useEffect(() => {
    let live = true;
    setLoading(true);
    setSession(null);
    setError("");
    service
      .load(documentId, currentLocale, demo ? undefined : projectId)
      .then((snapshot) => {
        if (live) {
          const recovery = new DraftRecoveryStore(
            recoveryScope(
              service.demo
                ? "demo:" + scenario
                : (service.cacheNamespace ?? "core"),
              snapshot,
            ),
          );
          const next = new EditorSession(service, snapshot, context, recovery);
          next.setOffline(!navigator.onLine);
          setSession(next);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // Context selection is local to the loaded identity, never a reason to reload the WorkingCopy.
  }, [service, documentId, currentLocale, projectId, attempt, demo]);
  return (
    <main className="document-editor flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
      {service.demo && (
        <div className="px-4 py-1 bg-amber-50 text-amber-900 text-xs border-b">
          演示模式 · 服务器数据仅在页面内存，本地未保存草稿使用浏览器缓存{" "}
          <button
            className="underline ml-3"
            onClick={() => {
              if (
                session &&
                (session.dirty || session.busy || session.pendingOperation) &&
                !confirm("连接其他服务将离开当前草稿，确定继续？")
              )
                return;
              setConnectOpen(true);
            }}
          >
            连接 Core API
          </button>
        </div>
      )}
      {loading ? (
        <div
          role="status"
          aria-label="正在加载编辑器"
          className="animate-pulse p-12 space-y-6"
        >
          <div className="h-7 w-2/3 bg-slate-100 rounded" />
          <div className="h-4 bg-slate-100 rounded" />
          <div className="h-32 bg-slate-100 rounded" />
        </div>
      ) : error ? (
        <div role="alert" className="p-12 space-y-5">
          <h1 className="text-xl font-semibold">无法打开文档</h1>
          <p>{error}</p>
          <button
            className={actionClass}
            onClick={() => setAttempt((x) => x + 1)}
          >
            重试加载
          </button>
          <button className={actionClass} onClick={() => setConnectOpen(true)}>
            连接 Core API
          </button>
        </div>
      ) : (
        session && (
          <EditorWorkspace
            key={`${documentId}/${currentLocale}/${attempt}`}
            session={session}
            snippetService={snippetService}
            assetService={assetService}
            onReload={() => setAttempt((x) => x + 1)}
            onSwitchLocale={switchLocale}
          />
        )
      )}
      {connectOpen && (
        <EditorDialog
          title="连接 Core API"
          onClose={() => setConnectOpen(false)}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const f = new FormData(event.currentTarget);
              connect({
                baseUrl: String(f.get("base")),
                token: String(f.get("token")),
              });
              setConnectOpen(false);
            }}
          >
            <p className="text-sm text-slate-500">
              凭证仅用于当前页面内存。使用当前路由中的 Document ID 和 Locale。
            </p>
            <label className="block">
              API 地址
              <input
                autoFocus
                required
                name="base"
                defaultValue="/api/v1"
                className="editor-input"
              />
            </label>
            <label className="block">
              Bearer 凭证
              <input
                required
                name="token"
                type="password"
                autoComplete="off"
                className="editor-input"
              />
            </label>
            <button className="editor-primary">连接并加载</button>
          </form>
        </EditorDialog>
      )}
    </main>
  );
}

function EditorWorkspace({
  session: s,
  snippetService,
  assetService,
  onReload,
  onSwitchLocale,
}: {
  session: EditorSession;
  snippetService: SnippetService;
  assetService: AssetService;
  onReload: () => void;
  onSwitchLocale?: (locale: string) => void;
}) {
  const [, render] = useState(0);
  const refresh = useCallback(() => render((x) => x + 1), []);
  // P2-T017 显示期解析上下文：record 随本工作区会话存活（EditorWorkspace
  // 按文档/语言重挂即重置，保存→重开回到"最新版本"口径），assetService
  // 槽位随后续连接保持最新；显示口径绝不写入文档 JSON。
  const imageDisplay = useMemo(() => createImageDisplayRef(assetService), []);
  imageDisplay.current.assetService = assetService;
  // P2-T026 附件卡片上下文：元数据会话缓存 + 下载/更换动作（稳定引用转发
  // 到 NodeView，service 随连接保持最新）。
  const attachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(assetService),
    [],
  );
  attachmentDisplay.current.assetService = assetService;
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
    download: (assetId: string) => void downloadAttachment(assetId),
    replace: (blockId: string, assetId: string) => {
      setSelectedRef({ type: "attachment", id: blockId, assetId });
      setAssetPickerMode("replace-attachment");
    },
  };
  const attachmentActions = attachmentActionsRef;
  const [contextOpen, setContextOpen] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [focus, setFocus] = useState(false);
  const [menu, setMenu] = useState<"insert" | "block" | "block-convert" | null>(
    null,
  );
  const [modal, setModal] = useState<
    | "submit"
    | "archive"
    | "history"
    | "compare"
    | "collection_picker"
    | "version_picker"
    | "add_locale_gap"
    | "edit_reference"
    | null
  >(null);
  const [assetPickerMode, setAssetPickerMode] = useState<
    "insert" | "replace" | "insert-attachment" | "replace-attachment" | null
  >(null);
  // P2-T025: 编辑器内直传的浮层状态。上传期不产生任何文档节点（KDoc 封闭
  // 合同不允许 uploading/progress 这类瞬态 attrs，air-editor 的占位节点做法
  // 会被适配器 fail-closed 拒绝）——上传成功才 insertImageAsset，失败零文档
  // 残留，浮层卡片承担 air-editor 占位节点的用户反馈职责。
  const [uploads, setUploads] = useState<
    {
      id: string;
      name: string;
      status: "uploading" | "failed";
      error?: string;
    }[]
  >([]);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  // useEditor 的 editorProps 闭包只捕获首帧函数；经稳定 ref 转发，粘贴/拖入
  // 始终调用最新的上传流程（与 imageDisplay ref 同款模式）。
  const startImageUploadsRef = useRef<(files: File[]) => void>(() => {});
  // P2-T025: 只读态点击图片的 lightbox 目标（经 imageDisplay ref 回调）。
  const [lightbox, setLightbox] = useState<{
    assetId: string;
    altText?: string;
    blockId: string;
  } | null>(null);
  // P2-T028: 斜杠面板（过滤态的 Insert Menu；条目与 `+` 菜单同一来源）。
  const slashItems = useMemo(
    () => insertKinds.map(([kind, label]) => ({ kind, label })),
    [],
  );
  const [slash, setSlash] = useState<{ open: boolean; index: number } | null>(
    null,
  );
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const [slashAnchor, setSlashAnchor] = useState<{
    top: number;
    left: number;
    flipTop: number;
  } | null>(null);
  const slashKeyRef = useRef<
    (view: EditorView, event: KeyboardEvent) => boolean
  >(() => false);
  const slashInsertRef = useRef<(kind: string) => void>(() => {});
  /**
   * P2-T032 F5：斜杠插入的待用锚点。素材库选取/直传是异步落点，锚点必须
   * 在斜杠提交时捕获并在结果返回时消费；普通 + 菜单插入保持顶层块锚点。
   */
  const pendingInsertAnchor = useRef<number | null>(null);
  const [selectedRef, setSelectedRef] = useState<{
    type: string;
    id?: string;
    assetId?: string;
    altText?: string;
    snippetId?: string;
    revision?: number;
    documentId?: string;
    apiDefinitionId?: string;
    operationId?: string;
    provider?: string;
    resourceId?: string;
  } | null>(null);
  const hashParams = new URLSearchParams(
    window.location.hash.split("?")[1] ?? "",
  );
  // P2-T018 read-only draft preview: the latest WorkingCopy rendered with
  // editable=false. Editor-only actions are hidden, the read-only context
  // toolbar stays, and Esc/the exit button drops mode=preview from the hash
  // (the workspace key remounts the working editor). The preview is the
  // current draft content — never a publication snapshot (Phase 3 scope).
  const previewMode = parsePreviewMode(window.location.hash);
  // P2-T021 block link target: independent of mode — a block link opened on
  // the working editor scrolls and highlights, and on a preview it does the
  // same read-only. The highlight is a temporary DOM class, never persisted.
  const highlightBlockId = parseBlockId(window.location.hash);
  const exitPreview = useCallback(() => {
    window.location.hash = exitPreviewHash(window.location.hash);
  }, []);
  const [viewMode, setViewMode] = useState<"editor" | "review">(
    hashParams.get("mode") === "review" ? "review" : "editor",
  );
  const hashRevision =
    hashParams.get("revision") ?? hashParams.get("targetRevision");
  const parsedRevision =
    hashRevision && Number.isInteger(Number(hashRevision))
      ? Number(hashRevision)
      : undefined;
  const hashBaseRev = hashParams.get("baseRevision");
  const parsedBaseRev =
    hashBaseRev && Number.isInteger(Number(hashBaseRev))
      ? Number(hashBaseRev)
      : undefined;
  const [selectedReviewRev, setSelectedReviewRev] = useState<
    number | undefined
  >(parsedRevision);
  const [selectedBaseRev, setSelectedBaseRev] = useState<number | undefined>(
    parsedBaseRev,
  );
  // P2-T022: the initial review view (全文 / 差异) — seeded once from the
  // deep link (mode=review&view=full) and set by the history dialog entries.
  const [selectedReviewView, setSelectedReviewView] = useState<ReviewViewMode>(
    reviewViewFromHash(window.location.hash),
  );
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [comparison, setComparison] = useState("");
  const [selection, setSelection] = useState(false);
  const [notice, setNotice] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  // P2-T021: the bubble stays mounted while keyboard focus is inside it.
  const [bubbleFocused, setBubbleFocused] = useState(false);
  // P2-T021 block link: transient confirmation after copying (never an alert —
  // copying is not an error) and the deep-link block id to highlight on open.
  const [blockLinkCopied, setBlockLinkCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // Floating block UI: everything is anchored to these boxes relative to the
  // `.editor-page` containing block, never inserted into the text flow.
  const pageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [hoverBlock, setHoverBlock] = useState<BlockBox | null>(null);
  const [selectionBlock, setSelectionBlock] = useState<BlockBox | null>(null);
  const [editorFocused, setEditorFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{
    top: number;
    left: number;
    flipTop: number;
  } | null>(null);
  const [bubbleAnchor, setBubbleAnchor] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const documentReferences = useMemo(() => {
    const refs: {
      type: string;
      id?: string;
      assetId?: string;
      altText?: string;
      snippetId?: string;
      revision?: number;
      documentId?: string;
      apiDefinitionId?: string;
      operationId?: string;
      provider?: string;
      resourceId?: string;
    }[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (
        [
          "image",
          "attachment",
          "snippetRef",
          "documentRef",
          "apiRef",
          "embed",
        ].includes(node.type)
      ) {
        refs.push({
          type: node.type,
          id: node.id ?? node.attrs?.id,
          assetId: node.attrs?.assetId,
          altText: node.attrs?.altText,
          snippetId: node.attrs?.snippetId,
          revision: node.attrs?.revision,
          documentId: node.attrs?.documentId,
          apiDefinitionId: node.attrs?.apiDefinitionId,
          operationId: node.attrs?.operationId,
          provider: node.attrs?.provider,
          resourceId: node.attrs?.resourceId,
        });
      }
      if (Array.isArray(node.content)) {
        node.content.forEach(walk);
      }
    };
    walk(s.draft.body);
    return refs;
  }, [s.draft.body]);
  // P2-T010 explicit upgrade: resolve per-Snippet approved revisions for every
  // snippetRef in this draft. Only approved revisions are ever offered; there
  // is no floating "latest" reference.
  const [snippetApproved, setSnippetApproved] = useState<
    Record<string, number[] | null>
  >({});
  // One in-flight/settled lookup per Locale+Snippet; the editor's own initial
  // content update re-runs this effect, so the cache must not live in state
  // nor be cancelled by effect cleanup.
  const snippetLookups = useRef(new Map<string, Promise<number[]>>());
  useEffect(() => {
    const locale = s.snapshot.draft.value.locale;
    const snippetIds = [
      ...new Set(
        documentReferences
          .filter((r) => r.type === "snippetRef" && r.snippetId)
          .map((r) => r.snippetId!),
      ),
    ];
    for (const id of snippetIds) {
      const key = `${locale}|${id}`;
      if (snippetLookups.current.has(key)) continue;
      // Each Locale owns an independent approved pointer (ADR-018).
      const lookup = snippetService
        .listSnippetRevisions(id, locale)
        .then((revisions) =>
          revisions
            .filter((rev) => rev.approvedAt !== null)
            .map((rev) => rev.revision)
            .sort((a, b) => a - b),
        )
        .catch(() => [] as number[]);
      snippetLookups.current.set(key, lookup);
      void lookup.then((approved) =>
        setSnippetApproved((prev) => ({ ...prev, [id]: approved })),
      );
    }
  }, [documentReferences, s.snapshot.draft.value.locale, snippetService]);
  const initialContent = useMemo(() => contentForEditor(s.content()), [s]);
  /**
   * P2-T028: 斜杠面板随文档/选区同步——锚段落离开斜杠形态（删除斜杠、
   * 移出、含空格的查询）即关闭；查询变化时把键盘下标夹紧到过滤结果内。
   */
  const syncSlash = useCallback(
    (e: Editor) => {
      setSlash((prev) => {
        if (!prev?.open) return prev;
        const parent = e.state.selection.$from.parent;
        const query = slashQueryFromParagraph(
          parent.type.name === "paragraph" ? parent.textContent : null,
        );
        if (query === null) return null;
        const count = filterSlashItems(slashItems, query).length;
        return {
          open: true,
          index: Math.min(prev.index, Math.max(0, count - 1)),
        };
      });
    },
    [slashItems],
  );
  /** Re-measure the selection's block and the bubble anchor after any change. */
  const syncFloating = useCallback((e: Editor) => {
    const page = pageRef.current;
    if (!page) return;
    const next = measureBlock(e, page, selectionBlockPos(e));
    if (next)
      setSelectionBlock((prev) => (sameBlock(prev, next) ? prev : next));
    const sel = e.state.selection;
    if (sel instanceof NodeSelection) {
      // P2-T028: image/attachment 的 NodeSelection 给上下文气泡（吸附块顶），
      // 其余原子引用（snippetRef 等）保持无气泡（卡片自带操作）。
      const name = sel.node.type.name;
      if (name !== "image" && name !== "attachment") {
        setBubbleAnchor(null);
        return;
      }
      try {
        const pageRect = page.getBoundingClientRect();
        const start = e.view.coordsAtPos(sel.from);
        setBubbleAnchor({
          top: start.top - pageRect.top,
          left: start.left + 24 - pageRect.left,
        });
      } catch {
        setBubbleAnchor(null);
      }
      return;
    }
    if (sel.empty) {
      setBubbleAnchor(null);
      return;
    }
    try {
      const pageRect = page.getBoundingClientRect();
      const start = e.view.coordsAtPos(sel.from);
      const end = e.view.coordsAtPos(sel.to);
      const sameLine = Math.abs(start.top - end.top) < 4;
      setBubbleAnchor({
        top: start.top - pageRect.top,
        left:
          (sameLine ? (start.left + end.left) / 2 : start.left + 24) -
          pageRect.left,
      });
    } catch {
      setBubbleAnchor(null);
    }
  }, []);
  const editor = useEditor(
    {
      extensions: createEditorExtensions({
        imageDisplay,
        attachmentDisplay,
        attachmentActions,
        hostHooks: {
          // 经稳定 ref 转发（见 startImageUploadsRef），闭包不随渲染过期。
          onImageFiles: (files: File[]) => startImageUploadsRef.current(files),
        },
      }),
      content: initialContent,
      editable: s.writable && !previewMode,
      enableContentCheck: true,
      editorProps: {
        attributes: {
          "aria-label": "文档正文",
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "false",
        },
        handleKeyDown: (view, event) => {
          // P2-T028: 斜杠面板开启时的键盘接管（↑↓ 选择、Enter 插入、Esc
          // 关闭——文本保留）。经稳定 ref 转发到最新处理函数。
          if (slashKeyRef.current(view, event)) return true;
          if (
            event.key === "/" &&
            !event.isComposing &&
            view.state.selection.$from.parent.textContent === ""
          ) {
            // P2-T028: "/" 不再拦截——字符照常入文，段落进入斜杠形态，
            // 面板以过滤形态呈现同一 Insert Menu 条目（冻结规则的过滤态）。
            const page = pageRef.current;
            if (page) {
              const pageRect = page.getBoundingClientRect();
              const caret = view.coordsAtPos(view.state.selection.from);
              setSlashAnchor({
                top: caret.bottom - pageRect.top + 6,
                left: caret.left - pageRect.left,
                flipTop: caret.top - pageRect.top - 6,
              });
            }
            setSlash({ open: true, index: 0 });
            return false;
          }
          return false;
        },
      },
      onCreate: ({ editor: e }) => syncFloating(e),
      onUpdate: ({ editor: e, transaction }) => {
        // setEditable emits an update with an empty transaction too, and a
        // non-editable view cannot hold user content input: only a real doc
        // change marks the draft dirty (the P2-T018 read-only preview must
        // never write a recovery cache or trigger an autosave).
        if (!transaction.docChanged || !e.isEditable) return;
        try {
          s.change(s.draft.title, editorJSON(e));
        } catch {
          /* validation banner retains input */
        }
        syncSlash(e);
        syncFloating(e);
        refresh();
      },
      onSelectionUpdate: ({ editor: e }) => {
        setSelection(!e.state.selection.empty);
        syncSlash(e);
        syncFloating(e);
        refresh();
      },
      onFocus: ({ editor: e }) => {
        setEditorFocused(true);
        syncFloating(e);
      },
      onBlur: () => setEditorFocused(false),
    },
    [s],
  );
  const run = useCallback(
    async (operation: () => Promise<unknown>) => {
      try {
        const result = operation();
        refresh();
        await result;
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "操作失败");
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  useEffect(() => {
    return s.subscribe(refresh);
  }, [s, refresh]);
  useEffect(() => {
    const online = () => {
      s.setOffline(false);
      refresh();
    };
    const offline = () => {
      s.setOffline(true);
      refresh();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, [s, refresh]);
  useEffect(() => {
    editor?.setEditable(
      !previewMode &&
        s.writable &&
        !s.busy &&
        !s.pendingOperation &&
        !s.recoveryPending,
    );
  }, [
    editor,
    s,
    s.busy,
    s.pendingOperation,
    s.writable,
    s.recoveryPending,
    previewMode,
  ]);
  // P2-T021: a block link opened this editor — scroll to the block and flash
  // a temporary highlight. The flash is a node decoration in the editor state
  // (blockHighlight.ts), so ProseMirror redraws re-apply it by construction
  // and nothing is written into the document. Works in the working editor and
  // the read-only preview alike.
  useEffect(() => {
    if (!editor || !highlightBlockId) return;
    const blockId = highlightBlockId;
    const selector = `[data-block-id="${CSS.escape(blockId)}"]`;
    const clear = () => {
      if (editor.isDestroyed) return;
      editor.view.dispatch(
        editor.view.state.tr.setMeta(blockHighlightKey, { blockId: null }),
      );
    };
    editor.view.dispatch(
      editor.view.state.tr.setMeta(blockHighlightKey, { blockId }),
    );
    // The decoration is state, so the DOM class appears with the next render;
    // only the scroll needs the connected element (pre-attach DOM matches are
    // skipped — same zero-geometry class of problem as measureBlock).
    let raf = 0;
    let tries = 0;
    const scroll = () => {
      const el = editor.view.dom.querySelector<HTMLElement>(selector);
      if (el && el.isConnected) {
        el.scrollIntoView({ block: "center" });
        return;
      }
      if (tries++ < 180) raf = requestAnimationFrame(scroll);
    };
    scroll();
    const timer = window.setTimeout(clear, 2600);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      clear();
    };
  }, [editor, highlightBlockId]);
  useEffect(() => {
    if (!blockLinkCopied) return;
    const timer = window.setTimeout(() => setBlockLinkCopied(false), 2600);
    return () => window.clearTimeout(timer);
  }, [blockLinkCopied]);
  useEffect(() => {
    if (
      previewMode ||
      !s.dirty ||
      s.blocked ||
      s.busy ||
      !s.writable ||
      s.offline ||
      s.recoveryPending ||
      s.savingDraft
    )
      return;
    const timer = setTimeout(() => {
      void run(() => s.save());
    }, 1200);
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    let acceptedHash = window.location.hash;
    const pending = () => s.dirty || s.busy || s.pendingOperation;
    const unload = (event: BeforeUnloadEvent) => {
      if (pending()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const navigate = (event: HashChangeEvent) => {
      if (
        window.location.hash !== acceptedHash &&
        pending() &&
        !window.confirm("草稿尚未保存或操作结果待确认，确定离开？")
      ) {
        history.replaceState(null, "", acceptedHash);
        event.stopImmediatePropagation();
        return;
      }
      acceptedHash = window.location.hash;
    };
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        // Read-only preview never saves; the browser's own dialog is fine.
        if (previewMode) return;
        event.preventDefault();
        void run(() => s.save());
        return;
      }
      // Esc is the keyboard exit of the read-only preview; an open dialog
      // keeps its own Escape handling and must not be closed twice.
      if (
        previewMode &&
        event.key === "Escape" &&
        !document.querySelector("dialog")
      ) {
        event.preventDefault();
        exitPreview();
      }
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("hashchange", navigate, true);
    window.addEventListener("keydown", keyboard);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("hashchange", navigate, true);
      window.removeEventListener("keydown", keyboard);
    };
  }, [s, run, previewMode, exitPreview]);
  useEffect(() => {
    if (menu)
      menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);
  // Initial measure once EditorContent has attached the view (it may lag the
  // first commit), then keep up with window resizes.
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const measure = () => {
      if (!editor.view.dom.isConnected) {
        raf = requestAnimationFrame(measure);
        return;
      }
      syncFloating(editor);
    };
    measure();
    const resize = () => syncFloating(editor);
    window.addEventListener("resize", resize);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [editor, syncFloating, viewMode]);
  // Hover tracking: the handle follows the block nearest to the pointer
  // (by Y only, so moving sideways onto the handle keeps the same block).
  useEffect(() => {
    const page = pageRef.current;
    if (!editor || !page) return;
    let frame = 0;
    const move = (event: MouseEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const pos = blockPosAtY(editor, event.clientY);
        const next = pos === null ? null : measureBlock(editor, page, pos);
        setHoverBlock((prev) => (sameBlock(prev, next) ? prev : next));
      });
    };
    const leave = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      setHoverBlock(null);
    };
    page.addEventListener("mousemove", move);
    page.addEventListener("mouseleave", leave);
    return () => {
      page.removeEventListener("mousemove", move);
      page.removeEventListener("mouseleave", leave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [editor, viewMode]);
  // A mouse selection in progress must not pop the bubble under the pointer.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const down = (event: MouseEvent) => {
      if (event.button === 0) setDragging(true);
    };
    const up = () => setDragging(false);
    dom.addEventListener("mousedown", down);
    document.addEventListener("mouseup", up);
    return () => {
      dom.removeEventListener("mousedown", down);
      document.removeEventListener("mouseup", up);
    };
  }, [editor]);
  // Pointer-down anywhere outside the menu or its handle closes the menu.
  // P2-T028: 斜杠面板同规则（menuRef 由两个浮层复用——二者互斥挂载）。
  useEffect(() => {
    if (!menu && !slash?.open) return;
    const down = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        !target ||
        menuRef.current?.contains(target) ||
        handleRef.current?.contains(target)
      )
        return;
      setMenu(null);
      setSlash(null);
      setSlashAnchor(null);
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [menu, slash?.open]);
  // Keep the menu inside the scrolling canvas: flip above the anchor when it
  // would run past the bottom, pull it left when it would run past the right.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el || !menuAnchor) return;
    const bounds = el
      .closest<HTMLElement>(".editor-canvas")
      ?.getBoundingClientRect();
    if (!bounds) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = bounds.bottom - rect.top;
    const anchorTop = rect.top - (menuAnchor.top - menuAnchor.flipTop);
    const spaceAbove = anchorTop - bounds.top;
    if (rect.height > spaceBelow && spaceAbove > spaceBelow)
      el.style.top = `${menuAnchor.flipTop - rect.height}px`;
    if (rect.right > bounds.right)
      el.style.left = `${Math.max(0, menuAnchor.left - (rect.right - bounds.right) - 8)}px`;
  }, [menu, menuAnchor]);
  // Preview disables every editing affordance: title input, floating handle,
  // contextual toolbar, insert/block menus and the bubble all key off this.
  const disabled =
    previewMode ||
    !s.writable ||
    s.busy ||
    s.pendingOperation ||
    s.recoveryPending;
  // P2-T021 walkthrough fix: the bubble must stay MOUNTED for as long as the
  // selection exists — unmounting it on editor blur (the old visibility rule)
  // removed it before the browser could move keyboard focus into it, so
  // inline formatting was mouse-only. While the editor is not focused (and
  // the link dialog is closed) the mounted bubble is visually idle and inert
  // until focus re-enters it.
  const bubbleMounted =
    !!bubbleAnchor && selection && !dragging && !menu && !disabled;
  const bubbleIdle = !(editorFocused || linkOpen || bubbleFocused);
  // While a menu is open the handle stays on its block; otherwise it follows
  // hover, falling back to the selection's block (hidden but measurable).
  const handleBlock = (menu ? null : hoverBlock) ?? selectionBlock;
  const handleVisible =
    !!handleBlock && (hoverBlock !== null || editorFocused || menu !== null);
  const contextual =
    editor.isActive("codeBlock") ||
    editor.isActive("table") ||
    editor.isActive("callout") ||
    editor.isActive("image") ||
    editor.isActive("snippetRef");
  // Centre the bubble on the selection but keep it inside the page.
  useLayoutEffect(() => {
    const el = bubbleRef.current;
    const page = pageRef.current;
    if (!el || !page || !bubbleAnchor) return;
    const half = el.offsetWidth / 2;
    el.style.left = `${Math.min(
      Math.max(bubbleAnchor.left, half + 4),
      page.clientWidth - half - 4,
    )}px`;
  }, [bubbleAnchor, bubbleMounted]);
  if (!editor) return null;
  const d = s.snapshot.draft.value;
  const closeMenu = () => {
    setMenu(null);
    editor.commands.focus();
  };
  /** Move the selection into `block` (as the old per-block rail did) and open the menu under the handle. */
  const openMenuAt = (kind: "insert" | "block", block: BlockBox) => {
    const node = editor.state.doc.nodeAt(block.pos);
    if (!node) return;
    const target = node.isAtom
      ? NodeSelection.create(editor.state.doc, block.pos)
      : TextSelection.near(editor.state.doc.resolve(block.pos + 1));
    if (!editor.state.selection.eq(target))
      editor.view.dispatch(editor.state.tr.setSelection(target));
    setMenuAnchor({
      top: block.top + block.line + HANDLE_SIZE / 2 + 4,
      left: block.left - HANDLE_OFFSET,
      flipTop: block.top + block.line - HANDLE_SIZE / 2 - 4,
    });
    setMenu(kind);
  };
  /**
   * 插入锚点（P2-T032 F5）：斜杠来源传入斜杠段落自身的位置（可位于列表项/
   * 单元格/callout 内）；其余入口沿用顶层块锚点（P2-T021 原子块语义）。
   */
  const insertAnchorPos = (anchor?: number | null) =>
    anchor ?? selectionBlockPos(editor);
  /** 统一插入落点：空段落原位替换，否则插到锚块之后（同一父容器内）。 */
  const insertBlockAt = (pos: number, content: JSONContent) => {
    editor
      .chain()
      .focus()
      .insertContentAt(insertRangeAt(editor.state.doc, pos), content)
      .run();
  };
  const insert = (kind: string, anchor?: number | null) => {
    if (kind === "image") {
      closeMenu();
      pendingInsertAnchor.current = anchor ?? null;
      setAssetPickerMode("insert");
      return;
    }
    if (kind === "attachment") {
      // P2-T026：附件插入同样走素材库选取（assetId 引用；无 AltText 语义）。
      closeMenu();
      pendingInsertAnchor.current = anchor ?? null;
      setAssetPickerMode("insert-attachment");
      return;
    }
    if (kind === "image-upload") {
      // P2-T025: 直传入口（与素材库选取并列；file input 的 onChange 派发
      // 到 startImageUploads）。
      closeMenu();
      pendingInsertAnchor.current = anchor ?? null;
      uploadInputRef.current?.click();
      return;
    }
    if (kind === "snippetRef") {
      closeMenu();
      insertSnippetRef(anchor ?? null);
      return;
    }
    // P2-T021 walkthrough fix: with an atom block selected (NodeSelection,
    // depth 0) the old `: 0` fallback anchored the insertion at the FIRST
    // block; insertAnchorPos resolves the selected block in every case.
    insertBlockAt(insertAnchorPos(anchor), blockContent(kind));
    closeMenu();
  };
  /** Insert a snippetRef pinned to an exact approved revision — never a placeholder or floating latest. */
  const insertSnippetRef = (anchor: number | null = null) => {
    void (async () => {
      let chosen: { snippetId: string; revision: number } | null = null;
      try {
        const { items } = await snippetService.listSnippets(
          s.snapshot.document.projectId,
          { limit: 100 },
        );
        for (const candidate of items) {
          const revisions = await snippetService.listSnippetRevisions(
            candidate.snippetId,
            s.snapshot.draft.value.locale,
          );
          const approved = revisions
            .filter((r) => r.approvedAt !== null)
            .map((r) => r.revision);
          if (approved.length > 0) {
            chosen = {
              snippetId: candidate.snippetId,
              revision: Math.max(...approved),
            };
            break;
          }
        }
      } catch {
        /* treated as no referencable snippet below */
      }
      if (!chosen) {
        setNotice("项目中暂无可引用的复用内容（需要至少一个已批准修订）");
        return;
      }
      // Same atom-block anchoring rule as insert() (P2-T021/P2-T032).
      insertBlockAt(insertAnchorPos(anchor), {
        type: "snippetRef",
        attrs: {
          id: newBlockId(),
          snippetId: chosen.snippetId,
          revision: chosen.revision,
        },
      });
    })();
  };
  /** Explicit upgrade: rewrite one snippetRef node attr in this WorkingCopy only. */
  const updateSnippetRefRevision = (blockId: unknown, revision: number) => {
    let targetPos: number | null = null;
    let targetAttrs: any = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "snippetRef" && node.attrs?.id === blockId) {
        targetPos = pos;
        targetAttrs = node.attrs;
        return false;
      }
      return true;
    });
    if (targetPos !== null && targetAttrs) {
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(targetPos, undefined, {
          ...targetAttrs,
          revision,
        }),
      );
    }
  };
  /**
   * 图片引用插入的唯一落点（素材库选取与编辑器内直传共用，P2-T025）。
   * assetVersion 只作会话内显示口径记录（P2-T017），绝不进入节点 attrs。
   */
  const insertImageAsset = (
    assetId: string,
    altText: string | undefined,
    assetVersion: number,
    anchor?: number | null,
  ) => {
    // Same atom-block anchoring rule as insert() (P2-T021/P2-T032).
    const attrs: Record<string, any> = {
      id: newBlockId(),
      assetId,
    };
    if (altText !== undefined) {
      attrs.altText = altText;
    }
    imageDisplay.current.record.pin(attrs.id, assetId, assetVersion);
    insertBlockAt(insertAnchorPos(anchor), {
      type: "image",
      attrs,
    });
  };
  /**
   * P2-T025: 编辑器内直传（粘贴/拖入/按钮三入口共用）。先校验后上传
   * （air-editor checkFile 语义）；createAsset 走 assetService（fixture/真实
   * 双路径）；成功即按当前选区插入 image 引用并记录会话显示版本；失败卡片
   * 保留错误原因、文档零残留。
   */
  const startImageUploads = async (
    files: File[],
    anchor: number | null = null,
  ) => {
    const batch = files.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name || "pasted-image",
      file,
    }));
    setUploads((prev) => [
      ...prev,
      ...batch.map(({ id, name }) => ({
        id,
        name,
        status: "uploading" as const,
      })),
    ]);
    for (const item of batch) {
      try {
        const validation = validateUploadFile(item.file);
        if (!validation.ok) {
          throw new Error(
            validation.reason === "too-large"
              ? "图片超过 8 MiB 上限"
              : validation.reason === "empty"
                ? "空文件无法上传"
                : "不是可显示的图片文件",
          );
        }
        const input = await fileToCreateAssetInput(item.file);
        const asset = await assetService.createAsset(
          s.snapshot.document.projectId,
          input,
        );
        insertImageAsset(
          asset.assetId,
          undefined,
          asset.currentVersion || 1,
          anchor,
        );
        setUploads((prev) => prev.filter((u) => u.id !== item.id));
      } catch (err) {
        setUploads((prev) =>
          prev.map((u) =>
            u.id === item.id
              ? {
                  ...u,
                  status: "failed" as const,
                  error: describeUploadFailure(err),
                }
              : u,
          ),
        );
      }
    }
  };
  startImageUploadsRef.current = startImageUploads;
  /**
   * P2-T028: 斜杠面板键盘接管（↑↓ 循环、Enter 插入、Esc 关闭且保留文本）。
   * 查询串从 view.state 实时读取（不依赖 React 态）；下标经 slashRef 读最新。
   */
  slashKeyRef.current = (view, event) => {
    const current = slashRef.current;
    if (!current?.open) return false;
    const parent = view.state.selection.$from.parent;
    const query = slashQueryFromParagraph(
      parent.type.name === "paragraph" ? parent.textContent : null,
    );
    if (query === null) {
      setSlash(null);
      return false;
    }
    const items = filterSlashItems(slashItems, query);
    if (items.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSlash({
        open: true,
        index: moveSlashIndex(
          current.index,
          event.key === "ArrowDown" ? 1 : -1,
          items.length,
        ),
      });
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const item = items[Math.min(current.index, items.length - 1)];
      if (item) slashInsertRef.current(item.kind);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSlash(null);
      return true;
    }
    return false;
  };
  /**
   * 插入前清空锚段落的斜杠文本，再走通用 insert（空段落会被原位替换）。
   * P2-T032 F5：锚点取斜杠段落自身（列表项/单元格/callout 内不再越过容器
   * 挂到顶层块之后），清空区间同样以该段落为准——斜杠文本零残留。
   */
  slashInsertRef.current = (kind: string) => {
    setSlash(null);
    setSlashAnchor(null);
    const target = slashInsertTarget(
      editor.state.doc,
      editor.state.selection.$from,
    );
    if (target.textRange)
      editor.view.dispatch(
        editor.state.tr.delete(target.textRange.from, target.textRange.to),
      );
    insert(kind, target.anchor.pos);
  };
  // 只读态图片点击 → lightbox（经 imageDisplay ref 回调，NodeView 侧只依赖
  // 稳定引用）。setState 稳定，effect 只需挂载一次。
  useEffect(() => {
    imageDisplay.current.onPreview = (info) => setLightbox(info);
    return () => {
      imageDisplay.current.onPreview = undefined;
    };
  }, [imageDisplay]);
  const handleAssetPicked = ({
    assetId,
    altText,
    assetVersion,
  }: AssetPickerResult) => {
    // P2-T032 F5：斜杠来源的锚点在这里消费（异步选取返回后仍落在原段落）。
    const anchor = pendingInsertAnchor.current;
    pendingInsertAnchor.current = null;
    if (assetPickerMode === "insert") {
      insertImageAsset(assetId, altText, assetVersion, anchor);
    } else if (assetPickerMode === "insert-attachment") {
      // P2-T026：附件节点只携带 assetId（下载/卡片元数据运行期解析）。
      insertBlockAt(insertAnchorPos(anchor), {
        type: "attachment",
        attrs: { id: newBlockId(), assetId },
      });
    } else if (assetPickerMode === "replace-attachment" && selectedRef) {
      let targetPos: number | null = null;
      let targetAttrs: any = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === selectedRef.id) {
          targetPos = pos;
          targetAttrs = node.attrs;
          return false;
        }
      });
      if (targetPos !== null && targetAttrs) {
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(targetPos, undefined, {
            ...targetAttrs,
            assetId,
          }),
        );
      }
    } else if (assetPickerMode === "replace" && selectedRef) {
      let targetPos: number | null = null;
      let targetAttrs: any = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === selectedRef.id) {
          targetPos = pos;
          targetAttrs = node.attrs;
          return false;
        }
      });
      if (targetPos !== null && targetAttrs) {
        const nextAttrs: Record<string, any> = {
          ...targetAttrs,
          assetId,
        };
        if (altText !== undefined) {
          nextAttrs.altText = altText;
        } else {
          delete nextAttrs.altText;
        }
        if (typeof selectedRef.id === "string")
          imageDisplay.current.record.pin(
            selectedRef.id,
            assetId,
            assetVersion,
          );
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(targetPos, undefined, nextAttrs),
        );
      }
    }
    setAssetPickerMode(null);
  };
  const blockAction = (action: "duplicate" | "delete" | "up" | "down") => {
    const { $from } = editor.state.selection,
      index = $from.index(0);
    if (index >= editor.state.doc.childCount) {
      closeMenu();
      return;
    }
    // P2-T021 walkthrough fix: an atom block (image/snippetRef/rule) is
    // selected as a NodeSelection whose $from sits at depth 0 — the old
    // `: 0` fallback deleted/moved the FIRST block instead of the selected
    // one. $from.pos IS the selected block's start position in that case.
    const pos = $from.depth ? $from.before(1) : $from.pos,
      node = editor.state.doc.child(index);
    const tr = editor.state.tr;
    if (action === "delete") tr.delete(pos, pos + node.nodeSize);
    if (action === "duplicate") {
      const fresh = (value: JSONContent): JSONContent => ({
        ...value,
        ...(value.attrs?.id
          ? { attrs: { ...value.attrs, id: newBlockId() } }
          : {}),
        ...(value.content ? { content: value.content.map(fresh) } : {}),
      });
      tr.insert(
        pos + node.nodeSize,
        editor.schema.nodeFromJSON(fresh(node.toJSON())),
      );
    }
    if (action === "up" && index > 0)
      tr.delete(pos, pos + node.nodeSize).insert(
        pos - editor.state.doc.child(index - 1).nodeSize,
        node,
      );
    if (action === "down" && index < editor.state.doc.childCount - 1)
      tr.delete(pos, pos + node.nodeSize).insert(
        pos + editor.state.doc.child(index + 1).nodeSize,
        node,
      );
    editor.view.dispatch(tr);
    closeMenu();
  };
  /** The top-level block the menu is anchored to (selection was moved there on open). */
  const currentBlock = () => editor.state.doc.nodeAt(selectionBlockPos(editor));
  // P2-T029：块级对齐/缩进只对段落与标题生效（KDoc block attrs），
  // 纯逻辑在 editor/blockFormat.ts；缺省值（左对齐/零缩进）不落盘。
  const blockFormattable = () => {
    const type = currentBlock()?.type.name;
    return type === "paragraph" || type === "heading";
  };
  const currentAlign = (): BlockAlign =>
    blockAlignOf(currentBlock()?.attrs.align);
  const currentIndent = (): number =>
    normalizeIndent(currentBlock()?.attrs.indent);
  const applyBlockAlign = (align: BlockAlign) => {
    const tr = setAlign(editor.state, align);
    if (tr) editor.view.dispatch(tr);
    closeMenu();
  };
  const adjustBlockIndent = (delta: number) => {
    const tr = changeIndent(editor.state, delta);
    if (tr) editor.view.dispatch(tr);
  };
  // P2-T021: the block menu's 转换 submenu covers the ten KDoc block kinds of
  // the frozen baseline; the current shape is offered disabled.
  const convertTargets: [BlockConvertTarget, string][] = [
    ["paragraph", "段落"],
    ["heading-1", "标题 1"],
    ["heading-2", "标题 2"],
    ["heading-3", "标题 3"],
    ["orderedList", "有序列表"],
    ["bulletList", "无序列表"],
    ["taskList", "任务列表"],
    ["codeBlock", "代码块"],
    ["blockquote", "引用"],
    ["callout", "提示 Callout"],
  ];
  const isCurrentConvertTarget = (target: BlockConvertTarget) => {
    const node = currentBlock();
    if (!node) return true;
    const [type, level] = target.startsWith("heading-")
      ? (["heading", Number(target.slice(8))] as const)
      : ([target, undefined] as const);
    return (
      node.type.name === type &&
      (type !== "heading" || node.attrs.level === level)
    );
  };
  /**
   * Block conversion keeps the ORIGINAL block id (frozen rule) — convertBlock
   * hands it to the first replacement; the existing id appendTransaction
   * assigns fresh stable ids to brand-new inner nodes. The dispatch is one
   * transaction, so the autosave gate and undo history behave as for typing.
   */
  const convertBlockTo = (target: BlockConvertTarget) => {
    const pos = selectionBlockPos(editor);
    const node = editor.state.doc.nodeAt(pos);
    if (!node || !isConvertibleBlock(node.type.name)) {
      closeMenu();
      return;
    }
    const replacements = convertBlock(node.toJSON(), target);
    editor.view.dispatch(
      editor.state.tr.replaceWith(
        pos,
        pos + node.nodeSize,
        replacements.map((replacement) =>
          editor.schema.nodeFromJSON(replacement),
        ),
      ),
    );
    closeMenu();
  };
  /**
   * Copy a block link anchored at the stable block id
   * (#/project/{id}/documents?documentId=..&locale=..&blockId=..; demo=editor
   * only from a fixture session, P2-T018 precedent — real-mode links are
   * never polluted with the demo switch). Opening the link scrolls to the
   * block and flashes a temporary highlight — in the working editor and the
   * read-only preview alike.
   */
  const copyBlockLink = () => {
    const blockId = currentBlock()?.attrs?.id;
    if (typeof blockId !== "string" || !blockId) {
      closeMenu();
      return;
    }
    const link = new URL(
      buildBlockLink({
        projectId: s.snapshot.document.projectId,
        documentId: s.snapshot.document.documentId,
        locale: s.snapshot.draft.value.locale,
        blockId,
        demo: s.service.demo,
      }),
      window.location.href,
    ).toString();
    void (async () => {
      try {
        await navigator.clipboard.writeText(link);
      } catch {
        // Clipboard API can be unavailable (insecure context): fall back to a
        // transient textarea + execCommand copy, same as browsers' legacy path.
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
      setBlockLinkCopied(true);
    })();
    closeMenu();
  };
  const historyOpen = async () => {
    setModal("history");
    setHistoryError("");
    try {
      setRevisions(await s.service.history(d.documentId, d.locale));
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "历史读取失败");
    }
  };
  const compare = async () => {
    setModal("compare");
    setComparison("正在读取服务器草稿…");
    try {
      await s.readComparison();
      setComparison("");
    } catch (e) {
      setComparison(e instanceof Error ? e.message : "服务器版本读取失败");
    }
    refresh();
  };
  const discard = () => {
    if (s.savingDraft || s.busy || s.pendingOperation) return;
    if (confirm("确认丢弃本地未保存输入和所选恢复缓存？此操作不可撤销。")) {
      s.discardLocalCache();
      onReload();
    }
  };
  if (viewMode === "review") {
    return (
      <RevisionReview
        projectId={s.snapshot.document.projectId}
        documentId={s.snapshot.document.documentId}
        locale={s.snapshot.draft.value.locale}
        targetRevisionNumber={selectedReviewRev}
        baseRevisionNumber={selectedBaseRev}
        service={s.service}
        assetService={assetService}
        demo={s.service.demo}
        initialView={selectedReviewView}
        onBack={() => {
          setViewMode("editor");
          setSelectedReviewRev(undefined);
          setSelectedBaseRev(undefined);
          setSelectedReviewView("diff");
          if (window.location.hash.includes("mode=review")) {
            window.location.hash = window.location.hash.replace(
              /[?&]mode=review(&revision=\d+)?(&baseRevision=\d+)?(&view=(full|diff))?/,
              "",
            );
          }
          onReload();
        }}
      />
    );
  }
  return (
    <>
      <div className="editor-actionbar border-b flex items-center flex-wrap gap-1 px-3 py-2">
        {!previewMode && (
          <>
            <button
              className={actionClass}
              aria-label="撤销"
              disabled={disabled || !undo(editor.state)}
              onClick={() => undo(editor.state, editor.view.dispatch)}
            >
              ↶
            </button>
            <button
              className={actionClass}
              aria-label="重做"
              disabled={disabled || !redo(editor.state)}
              onClick={() => redo(editor.state, editor.view.dispatch)}
            >
              ↷
            </button>
          </>
        )}
        <button
          className={actionClass}
          aria-pressed={focus}
          onClick={() => {
            setFocus(!focus);
            setPropertiesOpen(focus);
          }}
        >
          专注
        </button>
        <button
          className={actionClass}
          aria-expanded={contextOpen}
          onClick={() => setContextOpen(!contextOpen)}
        >
          空间上下文
        </button>
        <span className="flex-1" />
        {!previewMode && (
          <>
            <button
              className={actionClass}
              disabled={disabled || s.blocked || s.offline || !s.dirty}
              onClick={() => void run(() => s.save())}
            >
              保存草稿
            </button>
            <button
              className="editor-primary"
              disabled={disabled || !s.canSubmit || s.blocked || s.offline}
              onClick={() => setModal("submit")}
            >
              提交审核
            </button>
          </>
        )}
        {s.isInReview && (
          <button
            className={actionClass}
            onClick={() => {
              setSelectedReviewRev(s.reviewRevision ?? undefined);
              // P2-T022: the header entry keeps its historical diff default;
              // only the history dialog's 查看全文 opens the full text.
              setSelectedReviewView("diff");
              setViewMode("review");
            }}
          >
            审阅修订
          </button>
        )}
        <button className={actionClass} onClick={() => void historyOpen()}>
          修订历史
        </button>
        {!previewMode && (
          <button
            className={actionClass}
            disabled={disabled || s.blocked || s.offline}
            onClick={() => setModal("archive")}
          >
            归档
          </button>
        )}
        <button
          className={actionClass}
          aria-expanded={propertiesOpen}
          onClick={() => setPropertiesOpen(!propertiesOpen)}
        >
          属性
        </button>
      </div>
      {previewMode && (
        <div
          role="status"
          data-testid="preview-banner"
          className="p-3 bg-slate-100 text-sm border-b flex flex-wrap items-center gap-x-3 gap-y-1"
        >
          <span>
            只读预览 ·
            当前草稿内容（最新工作副本），非发布快照；发布预览由站点构建提供
          </span>
          <button className={actionClass} onClick={exitPreview}>
            退出预览 (Esc)
          </button>
        </div>
      )}
      {!previewMode && s.cacheWarning && (
        <div role="alert" className="p-3 bg-amber-50 text-sm">
          {s.cacheWarning}
        </div>
      )}
      {s.offline && (
        <div role="status" className="p-3 bg-amber-50 text-sm">
          离线 · 自动保存暂停，联网后需核对服务器草稿
        </div>
      )}
      {!previewMode && s.recoveryPending && (
        <div role="alert" className="p-3 bg-indigo-50 text-sm space-y-2">
          <p>
            发现本地未保存草稿。请明确选择恢复或丢弃；未自动覆盖服务器内容。
          </p>
          {s.recoveries.map((r) => (
            <div key={r.writer}>
              <span>
                {new Date(r.savedAt).toLocaleString()} · 第 {r.generation} 代 ·{" "}
                {r.draft.title}
              </span>{" "}
              <button
                className="editor-action"
                disabled={!s.writable}
                onClick={() => {
                  s.restore(r);
                  editor.commands.setContent(contentForEditor(s.content()), {
                    emitUpdate: false,
                  });
                  refresh();
                  void compare();
                }}
              >
                恢复并比较
              </button>
            </div>
          ))}
          <button className="editor-action" onClick={discard}>
            丢弃缓存并重新加载
          </button>
        </div>
      )}
      {(s.error || notice || s.blocked) && (
        <div
          role="alert"
          className="p-3 bg-rose-50 text-rose-900 text-sm border-b space-x-3"
        >
          <span>{s.error || notice || "保存已暂停，请比较服务器草稿"}</span>
          <button
            className="underline"
            disabled={s.savingDraft || s.busy || s.pendingOperation}
            onClick={() => void compare()}
          >
            比较服务器草稿
          </button>
          {s.pendingArchive ? (
            <button
              className="underline"
              disabled={s.conflict || s.offline || s.recoveryPending}
              onClick={() => {
                setNotice("");
                void run(() => s.retryArchive());
              }}
            >
              重试同一归档
            </button>
          ) : s.pendingSubmission ? (
            <button
              className="underline"
              disabled={s.conflict || s.offline || s.recoveryPending}
              onClick={() => {
                setNotice("");
                void run(() => s.retrySubmit());
              }}
            >
              重试同一提审
            </button>
          ) : (
            <button
              className="underline"
              disabled={s.conflict || s.offline || s.recoveryPending}
              onClick={() => {
                setNotice("");
                void run(() => s.retrySave());
              }}
            >
              用原基准重试保存
            </button>
          )}
          <button
            className="underline"
            disabled={s.savingDraft || s.busy || s.pendingOperation}
            onClick={discard}
          >
            放弃本地并重新加载
          </button>
        </div>
      )}
      {!s.writable && (
        <div role="status" className="p-3 bg-slate-100 text-sm">
          {s.snapshot.frozen
            ? "已归档 · 文档、空间或项目已冻结，只读查看"
            : "只读 · 当前没有编辑权限"}
        </div>
      )}
      <div className="editor-columns flex-1 flex min-h-0 overflow-hidden">
        {contextOpen && !focus && (
          <aside
            className="editor-context border-r bg-slate-50/60 p-4 overflow-y-auto"
            aria-label="Space Context"
          >
            <h2 className="font-semibold text-sm mb-4">空间内容上下文</h2>
            <p className="text-xs text-slate-500 mb-3">
              {s.snapshot.spaceName}
            </p>
            <a
              className="text-xs text-indigo-700"
              href={`#/project/${s.snapshot.document.projectId}/spaces?spaceId=${s.snapshot.document.spaceId}&tab=structure`}
            >
              管理空间结构 ↗
            </a>
            <p className="text-xs mt-5 text-slate-500">当前文档的所在位置</p>
            {s.snapshot.collections.length ? (
              s.snapshot.collections.map((c) => (
                <button
                  key={c.collectionId}
                  className={`context-occurrence ${s.activeContext === c.collectionId ? "active" : ""}`}
                  aria-pressed={s.activeContext === c.collectionId}
                  onClick={() => {
                    s.selectContext(c.collectionId);
                    refresh();
                  }}
                >
                  <span className="block text-xs mb-2">
                    ▱ {c.name}
                    {s.snapshot.document.membership.primaryCollectionId ===
                    c.collectionId
                      ? " ★ 主"
                      : ""}
                  </span>
                  <span className="text-sm">▤ {s.draft.title}</span>
                  <small className="block mt-2">
                    {s.activeContext === c.collectionId
                      ? "当前活动上下文"
                      : "同一文档"}
                  </small>
                </button>
              ))
            ) : (
              <button
                className="context-occurrence active"
                onClick={() => {
                  s.selectContext(null);
                  refresh();
                }}
              >
                Space 根节点 · 当前文档
              </button>
            )}
            {s.snapshot.collections.length > 0 && !s.activeContext && (
              <p className="text-xs text-slate-500">尚未选择活动上下文</p>
            )}
          </aside>
        )}
        <section
          className="editor-canvas flex-1 min-w-0 overflow-y-auto"
          aria-label="文档编辑区域"
        >
          <div
            className="editor-page mx-auto max-w-3xl px-10 py-9"
            ref={pageRef}
          >
            <header className="mb-8 border-b pb-6">
              <div
                className="flex flex-wrap gap-2 text-xs text-slate-500 mb-4"
                aria-live="polite"
              >
                <span className="text-amber-700">
                  {stateNames[s.snapshot.editorial.value.editorialState]}
                </span>
                {!previewMode && (
                  <>
                    <span>·</span>
                    <span data-testid="save-status">
                      {s.busy
                        ? "处理中…"
                        : s.savingDraft
                          ? "正在保存…"
                          : s.blocked
                            ? "保存已暂停"
                            : s.dirty
                              ? "未保存"
                              : "已保存"}
                    </span>
                  </>
                )}
                <span>
                  · {previewMode ? "预览为当前草稿内容" : "基于批准修订"}{" "}
                  {!previewMode &&
                    (s.draft.expectedApprovedRevision
                      ? `#${s.draft.expectedApprovedRevision}`
                      : "无")}
                </span>
                {s.isInReview && (
                  <>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedReviewRev(s.reviewRevision ?? undefined);
                        // Keep the historical diff default for this entry.
                        setSelectedReviewView("diff");
                        setViewMode("review");
                      }}
                      className="text-xs text-indigo-600 hover:text-indigo-800 underline font-semibold"
                    >
                      待审修订 #{s.reviewRevision} (审阅差异)
                    </button>
                  </>
                )}
              </div>
              <input
                ref={titleRef}
                aria-label="文档标题"
                className="editor-title w-full text-3xl font-bold tracking-tight outline-none bg-transparent"
                value={s.draft.title}
                disabled={disabled}
                onChange={(e) => {
                  try {
                    s.change(e.target.value, editorJSON(editor));
                  } catch {
                    /* report inline */
                  }
                  refresh();
                }}
              />
              <p className="text-xs text-slate-400 mt-4">
                {s.snapshot.spaceName} /{" "}
                {s.snapshot.collections.find(
                  (c) => c.collectionId === s.activeContext,
                )?.name ??
                  (s.snapshot.collections.length
                    ? "未选择目录上下文"
                    : "Space 根节点")}
              </p>
            </header>
            {!disabled && handleBlock && (
              <div
                ref={handleRef}
                className={`block-handle${handleVisible ? " is-visible" : ""}`}
                aria-label="当前块操作"
                style={{
                  top: handleBlock.top + handleBlock.line - HANDLE_SIZE / 2,
                  left: handleBlock.left - HANDLE_OFFSET,
                }}
              >
                <button
                  type="button"
                  aria-label="插入内容块"
                  aria-expanded={menu === "insert"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    menu === "insert"
                      ? closeMenu()
                      : openMenuAt("insert", handleBlock)
                  }
                >
                  ＋
                </button>
                <button
                  type="button"
                  aria-label="块菜单"
                  aria-expanded={menu === "block"}
                  title="点击弹出块菜单；按住拖动可移动该块（P2-T027）"
                  // P2-T027: 手柄拖拽排序——点击仍弹块菜单（冻结交互不变），
                  // 拖动进入原生 DnD：载荷经 dragReorder 挂到 view.dragging，
                  // 由 PM 原生 drop 处理移动（单事务，块 ID 随节点保留）。
                  // 菜单打开时 handleBlock 为 null（上方计算），拖拽天然互斥。
                  draggable
                  onDragStart={(e) => {
                    const range = dragBlockRange(
                      editor.state.doc,
                      editor.state.selection.from,
                      editor.state.selection.to,
                      handleBlock.pos,
                    );
                    if (!range) {
                      e.preventDefault();
                      return;
                    }
                    if (!beginBlockDrag(editor, range, e.nativeEvent))
                      e.preventDefault();
                  }}
                  onDragEnd={() => endBlockDrag(editor)}
                  // 注意：此处不能 preventDefault mousedown——Chrome 里压制
                  // mousedown 默认行为会连带抑制 draggable 的原生 dragstart
                  // （T027 旅程实测）。点击后的焦点管理交给菜单打开时的
                  // autoFocus 效果（menu effect 聚焦首个菜单项）。
                  onClick={() =>
                    menu === "block"
                      ? closeMenu()
                      : openMenuAt("block", handleBlock)
                  }
                >
                  ⠿
                </button>
              </div>
            )}
            {!disabled && contextual && selectionBlock && (
              <div
                className="block-toolbar"
                role="toolbar"
                aria-label="当前块设置"
                style={{
                  top: selectionBlock.top - 6,
                  left: selectionBlock.left,
                }}
              >
                {editor.isActive("codeBlock") && (
                  <label className="text-xs">
                    代码语言{" "}
                    <select
                      aria-label="代码语言"
                      value={editor.getAttributes("codeBlock").language ?? ""}
                      onChange={(e) =>
                        editor.commands.updateAttributes("codeBlock", {
                          language: e.target.value || undefined,
                        })
                      }
                    >
                      <option value="">纯文本</option>
                      <option>shell</option>
                      <option>javascript</option>
                      <option>json</option>
                    </select>
                  </label>
                )}
                {editor.isActive("table") && (
                  <TableActions
                    editor={editor}
                    onDone={() => editor.commands.focus()}
                  />
                )}
                {editor.isActive("callout") && (
                  <label className="text-xs">
                    提示类型{" "}
                    <select
                      aria-label="提示类型"
                      value={editor.getAttributes("callout").kind}
                      onChange={(e) =>
                        editor.commands.updateAttributes("callout", {
                          kind: e.target.value,
                        })
                      }
                    >
                      <option value="info">信息</option>
                      <option value="tip">建议</option>
                      <option value="warning">警告</option>
                      <option value="danger">危险</option>
                    </select>
                  </label>
                )}
                {editor.isActive("image") && (
                  <div className="flex items-center space-x-2 text-xs">
                    <span className="font-semibold text-slate-700">
                      图片 Asset:
                    </span>
                    <span className="font-mono text-slate-500">
                      {editor.getAttributes("image").assetId}
                    </span>
                    {(() => {
                      // 显示口径在界面可解释（AC#4）：会话所选版本固定显示，
                      // 保存→重开后回退素材最新版本口径；两者都不改文档 JSON。
                      const attrs = editor.getAttributes("image");
                      const pinned =
                        typeof attrs.id === "string" &&
                        typeof attrs.assetId === "string"
                          ? imageDisplay.current.record.pinnedVersion(
                              attrs.id,
                              attrs.assetId,
                            )
                          : undefined;
                      return (
                        <span
                          className="text-slate-400"
                          data-image-toolbar-caliber={
                            pinned !== undefined
                              ? `pinned:v${pinned}`
                              : "latest"
                          }
                        >
                          {pinned !== undefined
                            ? `显示 v${pinned}（本次所选）`
                            : "显示素材最新版本（重开后口径）"}
                        </span>
                      );
                    })()}
                    <button
                      type="button"
                      className="text-xs text-indigo-600 hover:underline cursor-pointer"
                      title="放大查看当前图片（P2-T025）"
                      onClick={() => {
                        const attrs = editor.getAttributes("image");
                        if (typeof attrs.assetId === "string" && attrs.assetId)
                          setLightbox({
                            assetId: attrs.assetId,
                            altText: attrs.altText,
                            blockId: String(attrs.id ?? ""),
                          });
                      }}
                    >
                      预览
                    </button>
                    <button
                      type="button"
                      className="text-xs text-indigo-600 hover:underline cursor-pointer"
                      onClick={() => {
                        const attrs = editor.getAttributes("image");
                        setSelectedRef({
                          type: "image",
                          id: attrs.id,
                          assetId: attrs.assetId,
                          altText: attrs.altText,
                        });
                        setAssetPickerMode("replace");
                      }}
                    >
                      更换素材
                    </button>
                    {(() => {
                      // P2-T030：对齐三值（缺省 = 左，界面按当前值高亮；
                      // "左"写 null 由保存边界剥掉，永不落盘 align:"left"）。
                      const current = imageAlignOf(
                        editor.getAttributes("image").align,
                      );
                      return (
                        <span
                          className="flex items-center space-x-1"
                          data-image-align-group=""
                        >
                          {imageAligns.map((align: ImageAlign) => (
                            <button
                              key={align}
                              type="button"
                              title={`图片${imageAlignLabels[align]}`}
                              aria-pressed={current === align}
                              data-image-align={align}
                              className={`text-xs cursor-pointer ${
                                current === align
                                  ? "font-semibold text-indigo-600"
                                  : "text-slate-500 hover:text-slate-700"
                              }`}
                              onClick={() =>
                                editor.commands.updateAttributes("image", {
                                  align: imageAlignAttr(align),
                                })
                              }
                            >
                              {align === "left"
                                ? "左"
                                : align === "center"
                                  ? "中"
                                  : "右"}
                            </button>
                          ))}
                        </span>
                      );
                    })()}
                    <label className="text-slate-600 ml-1">
                      AltText:{" "}
                      <input
                        aria-label="图片 AltText"
                        className="border rounded px-1.5 py-0.5 text-xs w-44"
                        placeholder={
                          editor.getAttributes("image").altText === undefined
                            ? "(继承素材库默认)"
                            : "留空为显式空"
                        }
                        value={editor.getAttributes("image").altText ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          editor.commands.updateAttributes("image", {
                            altText: val === "" ? "" : val,
                          });
                        }}
                      />
                    </label>
                    {editor.getAttributes("image").altText !== undefined && (
                      <button
                        type="button"
                        className="text-xs text-indigo-600 hover:underline cursor-pointer"
                        title="清除节点覆写，恢复继承素材库默认 AltText"
                        onClick={() => {
                          editor.commands.updateAttributes("image", {
                            altText: undefined,
                          });
                        }}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                )}
                {editor.isActive("attachment") && (
                  <div
                    className="flex items-center space-x-2 text-xs"
                    data-testid="attachment-toolbar"
                  >
                    <span className="font-semibold text-slate-700">
                      附件 Asset:
                    </span>
                    <span className="font-mono text-slate-500">
                      {editor.getAttributes("attachment").assetId}
                    </span>
                    <button
                      type="button"
                      className="text-xs text-indigo-600 hover:underline cursor-pointer"
                      title="下载素材当前版本字节（P2-T026）"
                      onClick={() => {
                        const attrs = editor.getAttributes("attachment");
                        if (typeof attrs.assetId === "string" && attrs.assetId)
                          void downloadAttachment(attrs.assetId);
                      }}
                    >
                      下载
                    </button>
                    <button
                      type="button"
                      className="text-xs text-indigo-600 hover:underline cursor-pointer"
                      title="重选附件素材（仅改 assetId）"
                      onClick={() => {
                        const attrs = editor.getAttributes("attachment");
                        setSelectedRef({
                          type: "attachment",
                          id: attrs.id,
                          assetId: attrs.assetId,
                        });
                        setAssetPickerMode("replace-attachment");
                      }}
                    >
                      更换素材
                    </button>
                    <span className="text-slate-400">
                      显示素材最新版本（重开后口径）
                    </span>
                  </div>
                )}
                {editor.isActive("snippetRef") && (
                  <div className="flex items-center space-x-2 text-xs">
                    <span className="font-semibold text-slate-700">
                      复用片段:
                    </span>
                    <span className="font-mono text-slate-500">
                      {editor.getAttributes("snippetRef").snippetId}
                    </span>
                    {(() => {
                      const snippetId = editor.getAttributes("snippetRef")
                        .snippetId as string | undefined;
                      const approved = snippetId
                        ? snippetApproved[snippetId]
                        : undefined;
                      const current =
                        (editor.getAttributes("snippetRef").revision as
                          | number
                          | undefined) ?? 1;
                      if (approved && approved.length > 0)
                        return (
                          <label className="text-slate-600 ml-1">
                            已批准修订:{" "}
                            <select
                              aria-label="片段修订号"
                              className="border rounded px-1.5 py-0.5 text-xs"
                              value={approved.includes(current) ? current : ""}
                              onChange={(e) => {
                                const num = parseInt(e.target.value, 10);
                                if (Number.isSafeInteger(num) && num >= 1)
                                  editor.commands.updateAttributes(
                                    "snippetRef",
                                    { revision: num },
                                  );
                              }}
                            >
                              {!approved.includes(current) && (
                                <option value="" disabled>
                                  #{current} (未批准/不存在)
                                </option>
                              )}
                              {approved.map((rev) => (
                                <option key={rev} value={rev}>
                                  #{rev}
                                </option>
                              ))}
                            </select>
                          </label>
                        );
                      return (
                        <span className="text-slate-400">
                          修订 #{current}（已批准修订列表不可用）
                        </span>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}
            {menu && !disabled && (
              <div
                className="editor-menu"
                ref={menuRef}
                role="menu"
                aria-label={
                  menu === "insert"
                    ? "插入内容"
                    : menu === "block"
                      ? "块操作"
                      : "块转换"
                }
                style={{
                  top: menuAnchor?.top ?? 0,
                  left: menuAnchor?.left ?? 0,
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeMenu();
                  }
                  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
                    e.preventDefault();
                    // Disabled items (the convert submenu always carries the
                    // current shape as one) are skipped — arrow navigation
                    // must never park the focus on a button that cannot take
                    // it (keyboard-only walkthrough fix, P2-T021).
                    const buttons = [
                      ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                        "button:not([disabled])",
                      ),
                    ];
                    const index = buttons.indexOf(
                      document.activeElement as HTMLButtonElement,
                    );
                    buttons[
                      (index +
                        (e.key === "ArrowDown" ? 1 : buttons.length - 1)) %
                        buttons.length
                    ]?.focus();
                  }
                }}
              >
                {menu === "insert" ? (
                  insertKinds.map(([kind, label]) => (
                    <button
                      role="menuitem"
                      key={kind}
                      onClick={() => insert(kind)}
                    >
                      {label}
                    </button>
                  ))
                ) : menu === "block-convert" ? (
                  <>
                    <button role="menuitem" onClick={() => setMenu("block")}>
                      ‹ 返回块操作
                    </button>
                    {convertTargets.map(([target, label]) => (
                      <button
                        role="menuitem"
                        key={target}
                        disabled={isCurrentConvertTarget(target)}
                        onClick={() => convertBlockTo(target)}
                      >
                        {label}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {isConvertibleBlock(currentBlock()?.type.name ?? "") && (
                      <button
                        role="menuitem"
                        onClick={() => setMenu("block-convert")}
                      >
                        转换为…
                      </button>
                    )}
                    {blockFormattable() && (
                      <>
                        <span
                          className="text-slate-400 text-xs px-1"
                          role="presentation"
                        >
                          对齐与缩进
                        </span>
                        {blockAligns.map((align) => (
                          <button
                            role="menuitem"
                            key={align}
                            aria-pressed={currentAlign() === align}
                            onClick={() => applyBlockAlign(align)}
                          >
                            {blockAlignLabels[align]}
                          </button>
                        ))}
                        <button
                          role="menuitem"
                          disabled={currentIndent() >= MAX_INDENT}
                          onClick={() => adjustBlockIndent(1)}
                        >
                          增加缩进
                        </button>
                        <button
                          role="menuitem"
                          disabled={currentIndent() <= 0}
                          onClick={() => adjustBlockIndent(-1)}
                        >
                          减少缩进
                        </button>
                      </>
                    )}
                    <button
                      role="menuitem"
                      onClick={() => blockAction("duplicate")}
                    >
                      复制块
                    </button>
                    <button role="menuitem" onClick={() => blockAction("up")}>
                      上移
                    </button>
                    <button role="menuitem" onClick={() => blockAction("down")}>
                      下移
                    </button>
                    <button role="menuitem" onClick={() => copyBlockLink()}>
                      复制块链接
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => blockAction("delete")}
                    >
                      删除块
                    </button>
                  </>
                )}
              </div>
            )}
            {slash?.open &&
              !disabled &&
              slashAnchor &&
              (() => {
                // P2-T028: 斜杠面板——过滤形态的 Insert Menu（条目同源）。
                // 键盘导航由 slashKeyRef 接管；点击/Enter 走 slashInsertRef
                // （先清空斜杠文本，再走通用 insert，空段落被替换）。
                const parent = editor.state.selection.$from.parent;
                const query = slashQueryFromParagraph(
                  parent.type.name === "paragraph" ? parent.textContent : null,
                );
                if (query === null) return null;
                const items = filterSlashItems(slashItems, query);
                if (items.length === 0)
                  return (
                    <div
                      className="editor-menu"
                      data-testid="slash-menu"
                      style={{
                        top: slashAnchor.top,
                        left: slashAnchor.left,
                      }}
                    >
                      <span className="text-slate-400 text-xs px-1 py-0.5">
                        无匹配的插入项（Esc 关闭）
                      </span>
                    </div>
                  );
                const index = Math.min(slash.index, items.length - 1);
                return (
                  <div
                    className="editor-menu slash-menu"
                    ref={menuRef}
                    role="listbox"
                    aria-label="斜杠插入面板"
                    data-testid="slash-menu"
                    data-slash-query={query}
                    style={{ top: slashAnchor.top, left: slashAnchor.left }}
                  >
                    {items.map((item, i) => (
                      <button
                        key={item.kind}
                        role="option"
                        aria-selected={i === index}
                        className={i === index ? "is-active" : undefined}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => slashInsertRef.current(item.kind)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                );
              })()}
            {blockLinkCopied && !disabled && (
              <div
                role="status"
                data-testid="block-link-copied"
                className="block-link-toast"
              >
                已复制块链接 · 打开链接将定位并高亮该块
              </div>
            )}
            {uploads.length > 0 && (
              <div
                className="editor-upload-cards"
                role="status"
                aria-label="图片上传进度"
                data-testid="editor-uploads"
              >
                {uploads.map((upload) => (
                  <div
                    key={upload.id}
                    className="editor-upload-card"
                    data-upload-status={upload.status}
                  >
                    <span className="editor-upload-name">{upload.name}</span>
                    {upload.status === "uploading" ? (
                      <span className="editor-upload-state">上传中…</span>
                    ) : (
                      <>
                        <span
                          className="editor-upload-error"
                          data-testid="upload-error"
                        >
                          {upload.error}
                        </span>
                        <button
                          type="button"
                          aria-label={`移除失败记录 ${upload.name}`}
                          onClick={() =>
                            setUploads((prev) =>
                              prev.filter((u) => u.id !== upload.id),
                            )
                          }
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
            {bubbleMounted &&
              (() => {
                // P2-T028: 上下文分发（air-editor SmartBubbleMenu 模型的
                // DocFabric 子集）：CellSelection 或表格内选区 → 表格菜单；
                // image/attachment 的 NodeSelection → 各自菜单；其余文本
                // 选区 → 文本格式（含高亮与链接操作）。
                // P2-T032 F4: 表格内文本选区并列行内格式组（分发见
                // editor/bubbleContext.ts，纯逻辑单测覆盖）。
                const sel = editor.state.selection;
                const view = bubbleView(sel, editor.isActive("table"));
                const bubbleContext = view.context;
                const inlineMarks = view.inlineMarks;
                const labels = {
                  text: "文本格式",
                  table: "表格操作",
                  image: "图片操作",
                  attachment: "附件操作",
                } as const;
                const attrsOf = () => {
                  const node = sel instanceof NodeSelection ? sel.node : null;
                  return {
                    id: node?.attrs?.id,
                    assetId: node?.attrs?.assetId,
                    altText: node?.attrs?.altText,
                    // P2-T030：image 显示 attrs（bubble 对齐三值读取）。
                    align: node?.attrs?.align,
                  };
                };
                const deleteBlock = () => blockAction("delete");
                // P2-T029：textStyle（颜色/字号）。封闭色板 + 预设字号，不用
                // 系统自由拾色器；未设置的属性由保存边界剥离，不会以 null 进
                // KDoc。改一项时保留另一项当前值（PM 同类型 mark 会被替换）。
                const textStyleNow = () =>
                  editor.getAttributes("textStyle") as {
                    color?: unknown;
                    fontSize?: unknown;
                  };
                const currentTextColor = () => {
                  const color = textStyleNow().color;
                  return typeof color === "string" ? color : "";
                };
                const currentFontSize = () => {
                  const size = textStyleNow().fontSize;
                  return typeof size === "number" ? String(size) : "";
                };
                const applyTextStyle = (patch: {
                  color?: string | null;
                  fontSize?: number | null;
                }) => {
                  const current = textStyleNow();
                  const next: Record<string, unknown> = {
                    ...(typeof current.color === "string"
                      ? { color: current.color }
                      : {}),
                    ...(typeof current.fontSize === "number"
                      ? { fontSize: current.fontSize }
                      : {}),
                    ...patch,
                  };
                  for (const key of Object.keys(next))
                    if (next[key] === null) delete next[key];
                  if (Object.keys(next).length === 0)
                    editor.chain().focus().unsetMark("textStyle").run();
                  else editor.chain().focus().setMark("textStyle", next).run();
                };
                const textTools = (
                  <>
                    {(
                      [
                        ["bold", "B"],
                        ["italic", "I"],
                        ["underline", "U"],
                        ["strike", "S"],
                        ["code", "</>"],
                        ["highlight", "H"],
                      ] as const
                    ).map(([mark, label]) => (
                      <button
                        key={mark}
                        aria-label={mark}
                        aria-pressed={editor.isActive(mark)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          editor.chain().focus().toggleMark(mark).run()
                        }
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setLinkOpen(true)}
                    >
                      链接
                    </button>
                    <select
                      aria-label="文字颜色"
                      className="editor-bubble-select"
                      value={currentTextColor()}
                      onChange={(e) =>
                        applyTextStyle({ color: e.target.value || null })
                      }
                    >
                      <option value="">默认颜色</option>
                      {textColors.map((color) => (
                        <option key={color.value} value={color.value}>
                          {color.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="字号"
                      className="editor-bubble-select"
                      value={currentFontSize()}
                      onChange={(e) =>
                        applyTextStyle({
                          fontSize: e.target.value
                            ? Number(e.target.value)
                            : null,
                        })
                      }
                    >
                      <option value="">默认字号</option>
                      {fontSizeOptions.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                    {editor.isActive("link") && (
                      <>
                        <span
                          className="editor-bubble-href"
                          data-testid="bubble-link-href"
                        >
                          {editor.getAttributes("link").href}
                        </span>
                        <button
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() =>
                            editor.chain().focus().unsetMark("link").run()
                          }
                        >
                          移除链接
                        </button>
                        <button
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            const href = String(
                              editor.getAttributes("link").href ?? "",
                            );
                            void navigator.clipboard
                              ?.writeText(href)
                              .catch(() => {});
                          }}
                        >
                          复制链接
                        </button>
                      </>
                    )}
                  </>
                );
                return (
                  <div
                    className={`editor-bubble${bubbleIdle ? " is-idle" : ""}`}
                    ref={bubbleRef}
                    role="toolbar"
                    aria-label={labels[bubbleContext]}
                    data-bubble-context={bubbleContext}
                    data-inline-marks={inlineMarks ? "true" : "false"}
                    style={{ top: bubbleAnchor?.top ?? 0, left: 0 }}
                    onFocus={() => setBubbleFocused(true)}
                    onBlur={(e) => {
                      if (
                        !e.currentTarget.contains(
                          e.relatedTarget as Node | null,
                        )
                      )
                        setBubbleFocused(false);
                    }}
                    onKeyDown={(e) => {
                      // Escape returns the focus to the text, closing the loop.
                      // view.focus() (synchronous) — the focus() COMMAND defers
                      // through requestAnimationFrame and would race callers.
                      if (e.key === "Escape") {
                        e.preventDefault();
                        editor.view.focus();
                      }
                    }}
                  >
                    {inlineMarks && textTools}
                    {bubbleContext === "table" && (
                      <>
                        <TableActions
                          editor={editor}
                          onDone={() => editor.commands.focus()}
                        />
                        {/* P2-T031：单元格背景色封闭色板（与文字色同一组
                            8 色；CellSelection 时作用于覆盖矩形全部格）。 */}
                        <select
                          aria-label="单元格背景色"
                          className="editor-bubble-select"
                          data-testid="table-cell-background"
                          value={currentCellBackground(editor.state)}
                          onMouseDown={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            if (
                              setCellBackground(e.target.value || null)(editor)
                            )
                              editor.commands.focus();
                          }}
                        >
                          <option value="">无底色</option>
                          {textColors.map((color) => (
                            <option key={color.value} value={color.value}>
                              {color.label}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                    {bubbleContext === "image" &&
                      (() => {
                        const attrs = attrsOf();
                        return (
                          <>
                            <span className="editor-bubble-href">
                              图片 · {attrs.assetId}
                            </span>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (typeof attrs.assetId === "string")
                                  setLightbox({
                                    assetId: attrs.assetId,
                                    altText: attrs.altText,
                                    blockId: String(attrs.id ?? ""),
                                  });
                              }}
                            >
                              预览
                            </button>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSelectedRef({
                                  type: "image",
                                  id: attrs.id,
                                  assetId: attrs.assetId,
                                  altText: attrs.altText,
                                });
                                setAssetPickerMode("replace");
                              }}
                            >
                              更换
                            </button>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (typeof attrs.assetId === "string")
                                  void downloadAttachment(attrs.assetId);
                              }}
                            >
                              下载
                            </button>
                            {(() => {
                              // P2-T030：气泡对齐三值，缺省高亮"左"；写回
                              // 走 updateAttributes，"左"为 null（不落盘）。
                              const current = imageAlignOf(attrs.align);
                              return imageAligns.map((align: ImageAlign) => (
                                <button
                                  key={align}
                                  onMouseDown={(e) => e.preventDefault()}
                                  aria-pressed={current === align}
                                  data-image-align={align}
                                  title={`图片${imageAlignLabels[align]}`}
                                  onClick={() =>
                                    editor.commands.updateAttributes("image", {
                                      align: imageAlignAttr(align),
                                    })
                                  }
                                >
                                  {align === "left"
                                    ? "左对齐"
                                    : align === "center"
                                      ? "居中"
                                      : "右对齐"}
                                </button>
                              ));
                            })()}
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={deleteBlock}
                            >
                              删除
                            </button>
                          </>
                        );
                      })()}
                    {bubbleContext === "attachment" &&
                      (() => {
                        const attrs = attrsOf();
                        return (
                          <>
                            <span className="editor-bubble-href">
                              附件 · {attrs.assetId}
                            </span>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (typeof attrs.assetId === "string")
                                  void downloadAttachment(attrs.assetId);
                              }}
                            >
                              下载
                            </button>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSelectedRef({
                                  type: "attachment",
                                  id: attrs.id,
                                  assetId: attrs.assetId,
                                });
                                setAssetPickerMode("replace-attachment");
                              }}
                            >
                              更换
                            </button>
                            <button
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={deleteBlock}
                            >
                              删除
                            </button>
                          </>
                        );
                      })()}
                  </div>
                );
              })()}
            <div
              className="editor-body"
              data-empty={editor.isEmpty ? "true" : undefined}
            >
              <EditorContent editor={editor} />
            </div>
          </div>
        </section>
        {propertiesOpen && !focus && (
          <aside
            className="editor-properties border-l p-5 overflow-y-auto"
            aria-label="文档属性"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b">
              <div className="flex items-center space-x-2">
                <span className="text-slate-500 text-sm">⚙</span>
                <h2 className="font-semibold text-sm">文档属性</h2>
              </div>
              <button
                className="text-slate-400 hover:text-slate-700 text-xs px-1.5 py-0.5 rounded"
                aria-label="收起文档属性"
                onClick={() => setPropertiesOpen(false)}
              >
                ✕
              </button>
            </div>

            {/* SECTION 1: 基础状态 */}
            <div className="space-y-4 mb-6">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                基础状态
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600">编校状态</span>
                <span
                  data-testid="editorial-badge"
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                    s.snapshot.frozen ||
                    s.snapshot.editorial.value.editorialState === "archived"
                      ? "bg-slate-100 text-slate-700 border-slate-300"
                      : s.snapshot.editorial.value.editorialState ===
                          "in_review"
                        ? "bg-blue-50 text-blue-800 border-blue-200"
                        : s.snapshot.editorial.value.editorialState ===
                            "approved"
                          ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                          : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                      s.snapshot.frozen ||
                      s.snapshot.editorial.value.editorialState === "archived"
                        ? "bg-slate-400"
                        : s.snapshot.editorial.value.editorialState ===
                            "in_review"
                          ? "bg-blue-500"
                          : s.snapshot.editorial.value.editorialState ===
                              "approved"
                            ? "bg-emerald-500"
                            : "bg-amber-500"
                    }`}
                  />
                  {stateNames[s.snapshot.editorial.value.editorialState] ??
                    "草稿"}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600">工作副本基准</span>
                <span className="font-mono text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 text-xs">
                  {s.snapshot.draft.value.approvedRevision
                    ? `修订 #${s.snapshot.draft.value.approvedRevision}`
                    : "无 (初始草稿)"}
                </span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">语言变体</span>
                  <span className="font-semibold text-slate-800">
                    {d.locale}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {s.snapshot.document.variants.map((v) => (
                    <button
                      key={v.locale}
                      type="button"
                      disabled={v.locale === d.locale}
                      className={`px-2 py-0.5 text-xs rounded border transition-colors ${
                        v.locale === d.locale
                          ? "bg-indigo-50 border-indigo-300 text-indigo-700 font-medium cursor-default"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                      }`}
                      onClick={() => onSwitchLocale?.(v.locale)}
                    >
                      {v.locale}
                      {v.locale === d.locale && " (当前)"}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="w-full mt-2 py-1 text-center text-xs text-indigo-700 hover:bg-indigo-50 rounded border border-dashed border-indigo-200 transition-colors"
                  onClick={() => setModal("add_locale_gap")}
                >
                  + 添加语言变体
                </button>
              </div>
            </div>

            {/* SECTION 2: 空间与集合归属 */}
            <div className="h-px bg-slate-200 mb-6" />
            <div className="space-y-3 mb-6">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  空间与集合归属
                </span>
                <span
                  data-testid="collection-count-badge"
                  className="text-[11px] text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded font-mono"
                >
                  {s.snapshot.collections.length} 个归属
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-xs">
                <div className="text-[11px] text-slate-400">所属知识空间</div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">
                    🏢 {s.snapshot.spaceName}
                  </span>
                  <span
                    className="text-[11px] text-slate-400"
                    title="文档只能属于一个知识空间，禁止跨空间移动"
                  >
                    空间不可变更
                  </span>
                </div>
              </div>
              <div className="space-y-2 text-xs">
                <div className="text-[11px] text-slate-400">
                  所在集合 (Collections):
                </div>
                {s.snapshot.collections.length === 0 ? (
                  <div className="p-2.5 rounded-lg border border-dashed border-slate-200 text-slate-400 text-center text-xs">
                    Space 根节点（未加入任何集合）
                  </div>
                ) : (
                  s.snapshot.collections.map((c) => {
                    const isPrimary =
                      s.snapshot.document.membership.primaryCollectionId ===
                      c.collectionId;
                    return (
                      <div
                        key={c.collectionId}
                        className={`p-2.5 rounded-lg border flex items-center justify-between text-xs transition-colors ${
                          isPrimary
                            ? "bg-indigo-50/70 border-indigo-200"
                            : "bg-white border-slate-200"
                        }`}
                      >
                        <div className="truncate mr-2">
                          <div className="flex items-center space-x-1.5">
                            {isPrimary ? (
                              <span className="text-indigo-600 font-bold">
                                ★
                              </span>
                            ) : (
                              <span className="text-slate-400">📂</span>
                            )}
                            <span className="font-semibold text-slate-800 truncate">
                              {c.name}
                            </span>
                          </div>
                          <div
                            className={`text-[10px] mt-0.5 ${
                              isPrimary ? "text-indigo-600" : "text-slate-400"
                            }`}
                          >
                            {isPrimary ? "主集合 · 默认面包屑来源" : "次级归属"}
                          </div>
                        </div>
                        <div className="flex items-center space-x-1 shrink-0">
                          {!isPrimary && s.writable && (
                            <button
                              type="button"
                              disabled={s.busy}
                              className="text-[11px] text-indigo-700 hover:underline px-1 py-0.5 disabled:opacity-40 disabled:cursor-not-allowed"
                              onClick={() =>
                                void run(() =>
                                  s.setPrimaryCollection(c.collectionId),
                                )
                              }
                            >
                              设为主
                            </button>
                          )}
                          {isPrimary && s.writable && (
                            <button
                              type="button"
                              disabled={s.busy}
                              className="text-[11px] text-slate-500 hover:text-slate-700 px-1 py-0.5 disabled:opacity-40 disabled:cursor-not-allowed"
                              onClick={() =>
                                void run(() => s.setPrimaryCollection(null))
                              }
                            >
                              取消主
                            </button>
                          )}
                          {s.writable && (
                            <button
                              type="button"
                              disabled={s.busy}
                              className="text-[11px] text-red-600 hover:bg-red-50 px-1.5 py-0.5 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                              onClick={() =>
                                void run(() =>
                                  s.removeCollectionMembership(c.collectionId),
                                )
                              }
                            >
                              移除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                {s.writable && (
                  <button
                    type="button"
                    disabled={s.busy}
                    className="w-full py-1.5 text-center text-xs text-indigo-700 hover:bg-indigo-50 rounded border border-dashed border-indigo-200 transition-colors flex items-center justify-center space-x-1 disabled:opacity-40 disabled:cursor-not-allowed"
                    onClick={() => setModal("collection_picker")}
                  >
                    <span>+ 添加到集合 (Collection Picker)</span>
                  </button>
                )}
                <p className="text-[11px] text-slate-400 leading-tight">
                  同一文档可归属于多个集合，各位置均引用同一文档实体。
                </p>
              </div>
            </div>

            {/* SECTION 3: 元数据与分类 */}
            <div className="h-px bg-slate-200 mb-6" />
            <div className="space-y-4 mb-6 text-xs">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                元数据与分类
              </div>
              <div className="space-y-1">
                <label className="text-slate-600 block font-medium">
                  目标受众
                </label>
                <select
                  aria-label="目标受众"
                  disabled={!s.writable || s.busy}
                  value={s.draft.audience}
                  className="w-full border border-slate-200 rounded p-1.5 text-xs bg-white focus:border-indigo-500 focus:outline-none disabled:opacity-40"
                  onChange={(e) => {
                    s.setAudience(e.target.value as SaveDraft["audience"]);
                    refresh();
                  }}
                >
                  <option value="Customer">Customer (产品客户)</option>
                  <option value="Public">Public (对外公开)</option>
                  <option value="Partner">Partner (合作伙伴)</option>
                  <option value="Internal">Internal (内部全员)</option>
                  <option value="Private">Private (仅限私密)</option>
                </select>
                <div className="text-[10px] text-slate-400">
                  受众为内容分类，非 RBAC 访问权限
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-slate-600 block font-medium">
                    适用产品版本
                  </label>
                  {s.writable && (
                    <button
                      type="button"
                      disabled={s.busy}
                      className="text-[11px] text-indigo-700 hover:underline disabled:opacity-40"
                      onClick={() => setModal("version_picker")}
                    >
                      + 添加版本
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {s.draft.applicableProductVersionIds.length === 0 ? (
                    <span className="text-slate-400 text-xs italic">
                      未指定适用版本
                    </span>
                  ) : (
                    s.draft.applicableProductVersionIds.map((vid) => {
                      const ver = (s.snapshot.availableVersions ?? []).find(
                        (v) => v.versionId === vid,
                      );
                      const label = ver ? ver.key : vid;
                      return (
                        <span
                          key={vid}
                          className="inline-flex items-center bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-xs border border-slate-200 font-mono"
                        >
                          {label}
                          {s.writable && (
                            <button
                              type="button"
                              disabled={s.busy}
                              aria-label={`移除版本 ${label}`}
                              className="ml-1.5 text-slate-400 hover:text-red-600 disabled:opacity-40"
                              onClick={() => {
                                s.removeApplicableProductVersion(vid);
                                refresh();
                              }}
                            >
                              ✕
                            </button>
                          )}
                        </span>
                      );
                    })
                  )}
                </div>
                <div className="text-[10px] text-slate-400">
                  产品默认版本仅影响新建文档初始值，不更改既有适用版本
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-slate-600 block font-medium">
                  文档负责人
                </label>
                <div className="flex items-center space-x-2 p-1.5 bg-slate-50 rounded border border-slate-200">
                  <div className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] flex items-center justify-center font-bold">
                    {(s.snapshot.document.ownerUserId ?? "未")[0].toUpperCase()}
                  </div>
                  <span className="text-slate-800 font-medium">
                    {s.snapshot.document.ownerUserId ?? "未指定"}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400">
                  负责人元数据不授予权限
                </div>
              </div>
            </div>

            {/* SECTION 4: 文档内合法引用与发布引用 */}
            <div className="h-px bg-slate-200 mb-6" />
            <div className="space-y-3 mb-6 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  文档内合法引用
                </span>
                <span className="text-[10px] text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                  精确绑定
                </span>
              </div>
              <div className="space-y-2">
                {documentReferences.length === 0 ? (
                  <div className="text-slate-400 text-xs italic">
                    正文中暂无资源引用
                  </div>
                ) : (
                  documentReferences.map((ref, idx) => (
                    <div
                      key={ref.id ?? idx}
                      className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700">
                          {ref.type === "image"
                            ? "🖼️ 图片 Asset"
                            : ref.type === "snippetRef"
                              ? "🧩 复用片段 Snippet"
                              : ref.type === "attachment"
                                ? "📎 附件 Asset"
                                : ref.type === "documentRef"
                                  ? "📄 文档引用"
                                  : "🔗 外部引用"}
                        </span>
                        {s.writable && (
                          <div className="flex items-center gap-2">
                            {ref.type === "image" && (
                              <button
                                type="button"
                                disabled={s.busy}
                                className="text-[11px] text-indigo-700 hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setSelectedRef(ref);
                                  setAssetPickerMode("replace");
                                }}
                              >
                                更换素材
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={s.busy}
                              className="text-[11px] text-slate-600 hover:underline disabled:opacity-40"
                              onClick={() => {
                                setSelectedRef(ref);
                                setModal("edit_reference");
                              }}
                            >
                              编辑引用
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 truncate">
                        {ref.assetId ??
                          ref.snippetId ??
                          ref.documentId ??
                          (ref.apiDefinitionId
                            ? `${ref.apiDefinitionId}/${ref.operationId}`
                            : ref.provider
                              ? `${ref.provider}:${ref.resourceId}`
                              : ref.id)}
                      </div>
                      {ref.type === "image" && (
                        <div className="text-[10px] text-slate-500">
                          AltText:{" "}
                          {ref.altText === undefined
                            ? "继承素材默认 (未覆写)"
                            : ref.altText === ""
                              ? "显式留空 (装饰图片)"
                              : `覆写: "${ref.altText}"`}
                        </div>
                      )}
                      {ref.type === "snippetRef" && (
                        <div className="text-[10px] text-slate-500 space-y-1">
                          <div>已批准修订 #{ref.revision ?? 1}</div>
                          {(() => {
                            const approved =
                              ref.snippetId != null
                                ? snippetApproved[ref.snippetId]
                                : undefined;
                            if (!approved || approved.length === 0) return null;
                            const pinned = ref.revision ?? 1;
                            const latest = Math.max(...approved);
                            if (latest <= pinned)
                              return (
                                <div className="text-emerald-700">
                                  已是最新已批准修订
                                </div>
                              );
                            return (
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-medium">
                                  #{pinned} 待升级（可用 #{latest}）
                                </span>
                                {s.writable && (
                                  <button
                                    type="button"
                                    disabled={s.busy}
                                    data-testid={`snippet-upgrade-${ref.id ?? ""}`}
                                    className="text-[11px] text-indigo-700 hover:underline disabled:opacity-40"
                                    onClick={() =>
                                      updateSnippetRefRevision(ref.id, latest)
                                    }
                                  >
                                    显式升级到 #{latest}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              <div className="text-[10px] text-slate-400 leading-tight">
                Snippet 固定精确已批准修订；显式升级只改消费者草稿并重新提审。
              </div>
              <div className="pt-2 border-t">
                <button
                  type="button"
                  className="text-xs text-indigo-700 hover:underline"
                  onClick={() => void historyOpen()}
                >
                  查看不可变修订历史 →
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>
      {modal === "submit" && (
        <EditorDialog title="提交精确修订审核" onClose={() => setModal(null)}>
          <p className="text-sm">
            确认后保存当前草稿，创建不可变修订，并以该精确修订作为审核目标。批准后由站点单独发布。
          </p>
          <p className="font-semibold">
            {s.draft.title} · {d.locale}
          </p>
          <button
            className="editor-primary"
            onClick={() => {
              setModal(null);
              void run(() => s.submit());
            }}
          >
            确认提交审核
          </button>
        </EditorDialog>
      )}
      {modal === "archive" && (
        <EditorDialog title="归档当前语言文档" onClose={() => setModal(null)}>
          <p className="text-sm">
            归档 {d.locale}{" "}
            后冻结编辑与提审，历史修订保留。此操作与移除集合归属不同。
          </p>
          <button
            className="editor-primary"
            onClick={() => {
              setModal(null);
              void run(() => s.archive());
            }}
          >
            确认归档
          </button>
        </EditorDialog>
      )}
      {modal === "history" && (
        <EditorDialog title="修订历史" onClose={() => setModal(null)}>
          {historyError ? (
            <p role="alert">{historyError}</p>
          ) : revisions.length ? (
            revisions.map((r) => (
              <div
                key={r.revision}
                className="border-b py-2 text-sm flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">
                    <span>修订 #{r.revision}</span> · {r.title}
                  </div>
                  <p
                    className="text-xs text-slate-400 font-mono truncate"
                    title={r.sourceWorkingCopyVersion}
                  >
                    来源草稿: {r.sourceWorkingCopyVersion}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedReviewRev(r.revision);
                      // Explicit diff: the 审阅差异 entry always opens the
                      // diff view, even right after a 查看全文 click.
                      setSelectedReviewView("diff");
                      setModal(null);
                      setViewMode("review");
                    }}
                    className="px-2.5 py-1 text-xs bg-indigo-50 text-indigo-700 rounded border border-indigo-200 hover:bg-indigo-100 font-medium transition-colors"
                  >
                    审阅差异
                  </button>
                  {/* P2-T022: direct entry to this exact revision's read-only
                      full text (same wiring as 审阅差异, initial view full). */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedReviewRev(r.revision);
                      setSelectedReviewView("full");
                      setModal(null);
                      setViewMode("review");
                    }}
                    className="px-2.5 py-1 text-xs bg-slate-50 text-slate-700 rounded border border-slate-200 hover:bg-slate-100 font-medium transition-colors"
                  >
                    查看全文
                  </button>
                </div>
              </div>
            ))
          ) : (
            <p className="text-sm text-slate-500">
              暂无加载的不可变修订。保存草稿不会生成修订。
            </p>
          )}
        </EditorDialog>
      )}
      {modal === "compare" && (
        <DraftComparison
          session={s}
          status={comparison}
          onClose={() => setModal(null)}
          onDiscard={discard}
          onSave={() => {
            if (
              confirm(
                "已核对差异，确认使用本地完整内容替换所比较的服务器草稿？",
              )
            ) {
              void run(async () => {
                await s.saveCompared();
                setModal(null);
              });
            }
          }}
        />
      )}
      {linkOpen && (
        <EditorDialog title="插入链接" onClose={() => setLinkOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const href = String(new FormData(e.currentTarget).get("href"));
              if (
                /^(https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.test(
                  href,
                )
              ) {
                editor.chain().focus().setMark("link", { href }).run();
                setLinkOpen(false);
              } else setNotice("链接仅支持 http、https、mailto 与块锚点");
            }}
          >
            <label>
              链接地址
              <input name="href" autoFocus required className="editor-input" />
            </label>
            <button className="editor-primary mt-4">确认链接</button>
          </form>
        </EditorDialog>
      )}
      {modal === "add_locale_gap" && (
        <EditorDialog title="添加语言变体" onClose={() => setModal(null)}>
          <div className="space-y-3 text-xs text-slate-700">
            <p className="font-semibold text-amber-800 bg-amber-50 p-2.5 rounded border border-amber-200">
              契约缺口说明：当前 OpenAPI 0.11.0
              契约缺少为既有文档追加语言变体的正式接口（POST
              /documents/&#123;id&#125;/variants 尚未定义）。
            </p>
            <p>
              依据 ADR-012
              架构决定与系统冻结规则，同一文档的所有语言变体必须严格共享唯一
              Document
              ID，严禁使用临时私有格式或通过新建文档（createDocument）产生新
              identity 破坏变体聚合关系。
            </p>
            <p className="text-slate-500">
              为保证数据完整性与架构不变量，追加变体功能已受控暂停，待正式契约发布后开放。既有语言变体可正常在上方属性面板中切换编辑。
            </p>
            <button
              type="button"
              className="editor-primary w-full mt-4"
              onClick={() => setModal(null)}
            >
              我知道了
            </button>
          </div>
        </EditorDialog>
      )}
      {modal === "collection_picker" && (
        <EditorDialog title="添加到集合" onClose={() => setModal(null)}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              选择当前空间下可选的集合加入。同一文档可归属于多个集合，各位置均引用同一文档实体，不形成副本。
            </p>
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {(s.snapshot.availableCollections ?? []).filter(
                (c) =>
                  !s.snapshot.document.membership.collectionIds.includes(
                    c.collectionId,
                  ),
              ).length === 0 ? (
                <p className="text-slate-400 italic py-2">
                  当前空间下所有集合均已加入，暂无其他可选集合。
                </p>
              ) : (
                (s.snapshot.availableCollections ?? [])
                  .filter(
                    (c) =>
                      !s.snapshot.document.membership.collectionIds.includes(
                        c.collectionId,
                      ),
                  )
                  .map((c) => (
                    <div
                      key={c.collectionId}
                      className="p-2 rounded border border-slate-200 flex items-center justify-between bg-white hover:bg-slate-50"
                    >
                      <div className="flex items-center space-x-1.5 truncate mr-2">
                        <span className="text-slate-400">📂</span>
                        <span className="font-medium text-slate-800 truncate">
                          {c.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="editor-primary text-xs py-1 px-2.5 shrink-0"
                        onClick={() => {
                          setModal(null);
                          void run(() =>
                            s.addCollectionMembership(c.collectionId),
                          );
                        }}
                      >
                        加入集合
                      </button>
                    </div>
                  ))
              )}
            </div>
            <button
              type="button"
              className="editor-action w-full mt-2"
              onClick={() => setModal(null)}
            >
              取消
            </button>
          </div>
        </EditorDialog>
      )}
      {modal === "version_picker" && (
        <EditorDialog title="添加适用产品版本" onClose={() => setModal(null)}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              选择此文档适用的产品版本。修改适用版本随当前草稿保存。
            </p>
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {(s.snapshot.availableVersions ?? []).filter(
                (v) =>
                  !s.draft.applicableProductVersionIds.includes(v.versionId),
              ).length === 0 ? (
                <p className="text-slate-400 italic py-2">
                  所有项目版本均已添加或暂无可用版本。
                </p>
              ) : (
                (s.snapshot.availableVersions ?? [])
                  .filter(
                    (v) =>
                      !s.draft.applicableProductVersionIds.includes(
                        v.versionId,
                      ),
                  )
                  .map((v) => (
                    <div
                      key={v.versionId}
                      className="p-2 rounded border border-slate-200 flex items-center justify-between bg-white hover:bg-slate-50"
                    >
                      <div>
                        <div className="font-semibold text-slate-800">
                          {v.key}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {v.name} ({v.status})
                        </div>
                      </div>
                      <button
                        type="button"
                        className="editor-primary text-xs py-1 px-2.5 shrink-0"
                        onClick={() => {
                          s.addApplicableProductVersion(v.versionId);
                          refresh();
                          setModal(null);
                        }}
                      >
                        添加
                      </button>
                    </div>
                  ))
              )}
            </div>
            <button
              type="button"
              className="editor-action w-full mt-2"
              onClick={() => setModal(null)}
            >
              取消
            </button>
          </div>
        </EditorDialog>
      )}
      {modal === "edit_reference" && selectedRef && (
        <EditorDialog
          title={`编辑引用 · ${selectedRef.type === "image" ? "图片 Asset" : selectedRef.type === "snippetRef" ? "复用片段" : selectedRef.type}`}
          onClose={() => {
            setModal(null);
            setSelectedRef(null);
          }}
        >
          <form
            className="space-y-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              if (selectedRef.type === "image") {
                const altChoice = form.get("altChoice") as string;
                const altCustom = form.get("altCustom") as string;
                const altText =
                  altChoice === "omit"
                    ? undefined
                    : altChoice === "empty"
                      ? ""
                      : altCustom;
                let targetPos: number | null = null;
                let targetAttrs: any = null;
                editor.state.doc.descendants((node, pos) => {
                  if (node.attrs?.id === selectedRef.id) {
                    targetPos = pos;
                    targetAttrs = node.attrs;
                    return false;
                  }
                });
                if (targetPos !== null && targetAttrs) {
                  editor.view.dispatch(
                    editor.state.tr.setNodeMarkup(targetPos, undefined, {
                      ...targetAttrs,
                      altText,
                    }),
                  );
                }
              } else if (selectedRef.type === "snippetRef") {
                const rawRev = form.get("revision") as string;
                const parsed = parseInt(rawRev, 10);
                const rev =
                  Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
                let targetPos: number | null = null;
                let targetAttrs: any = null;
                editor.state.doc.descendants((node, pos) => {
                  if (node.attrs?.id === selectedRef.id) {
                    targetPos = pos;
                    targetAttrs = node.attrs;
                    return false;
                  }
                });
                if (targetPos !== null && targetAttrs) {
                  editor.view.dispatch(
                    editor.state.tr.setNodeMarkup(targetPos, undefined, {
                      ...targetAttrs,
                      revision: rev,
                    }),
                  );
                }
              }
              setModal(null);
              setSelectedRef(null);
            }}
          >
            <div className="font-mono text-xs p-2 bg-slate-50 rounded border">
              ID:{" "}
              {selectedRef.assetId ??
                selectedRef.snippetId ??
                selectedRef.documentId ??
                (selectedRef.apiDefinitionId
                  ? `${selectedRef.apiDefinitionId}/${selectedRef.operationId}`
                  : selectedRef.provider
                    ? `${selectedRef.provider}:${selectedRef.resourceId}`
                    : selectedRef.id)}
            </div>
            {selectedRef.type === "image" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="font-medium block text-slate-700">
                    AltText 语义
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setModal(null);
                      setAssetPickerMode("replace");
                    }}
                    className="text-[11px] text-indigo-700 hover:underline"
                  >
                    从素材库更换图片…
                  </button>
                </div>
                <div className="space-y-1">
                  <label className="flex items-center space-x-2">
                    <input
                      type="radio"
                      name="altChoice"
                      value="omit"
                      defaultChecked={selectedRef.altText === undefined}
                    />
                    <span>继承素材默认值 (省略 altText)</span>
                  </label>
                  <label className="flex items-center space-x-2">
                    <input
                      type="radio"
                      name="altChoice"
                      value="empty"
                      defaultChecked={selectedRef.altText === ""}
                    />
                    <span>显式空字符串 (装饰性图片，屏幕阅读器忽略)</span>
                  </label>
                  <label className="flex items-center space-x-2">
                    <input
                      type="radio"
                      name="altChoice"
                      value="custom"
                      defaultChecked={
                        selectedRef.altText !== undefined &&
                        selectedRef.altText !== ""
                      }
                    />
                    <span>当前上下文覆写</span>
                  </label>
                </div>
                <input
                  name="altCustom"
                  defaultValue={selectedRef.altText ?? ""}
                  placeholder="输入覆写的 AltText"
                  className="editor-input mt-1"
                />
              </div>
            )}
            {selectedRef.type === "snippetRef" && (
              <div className="space-y-2">
                <label className="font-medium block text-slate-700">
                  固定已批准修订（仅允许精确已批准修订）
                </label>
                {(() => {
                  const approved = selectedRef.snippetId
                    ? snippetApproved[selectedRef.snippetId]
                    : undefined;
                  const pinned = selectedRef.revision ?? 1;
                  if (approved && approved.length > 0)
                    return (
                      <select
                        name="revision"
                        defaultValue={approved.includes(pinned) ? pinned : ""}
                        className="editor-input"
                        aria-label="固定已批准修订号"
                      >
                        {!approved.includes(pinned) && (
                          <option value="" disabled>
                            #{pinned} (未批准或不存在，须重新选择)
                          </option>
                        )}
                        {approved.map((rev) => (
                          <option key={rev} value={rev}>
                            修订 #{rev}
                            {rev === Math.max(...approved)
                              ? " (最新已批准)"
                              : ""}
                          </option>
                        ))}
                      </select>
                    );
                  return (
                    <input
                      name="revision"
                      type="number"
                      min="1"
                      step="1"
                      required
                      defaultValue={pinned}
                      className="editor-input"
                      aria-label="固定已批准修订号"
                    />
                  );
                })()}
                <p className="text-[10px] text-slate-400">
                  显式升级只改消费者草稿并重新提审，不改写源 Snippet；无 latest
                  浮动引用。
                </p>
              </div>
            )}
            <div className="flex justify-end space-x-2 pt-2">
              <button
                type="button"
                className="editor-action"
                onClick={() => {
                  setModal(null);
                  setSelectedRef(null);
                }}
              >
                取消
              </button>
              <button type="submit" className="editor-primary">
                保存引用
              </button>
            </div>
          </form>
        </EditorDialog>
      )}
      {assetPickerMode && (
        <AssetPickerModal
          projectId={s.snapshot.document.projectId}
          assetService={assetService}
          initialAssetId={
            assetPickerMode === "replace" ||
            assetPickerMode === "replace-attachment"
              ? selectedRef?.assetId
              : undefined
          }
          initialAltText={
            assetPickerMode === "replace" ? selectedRef?.altText : undefined
          }
          onSelect={handleAssetPicked}
          onClose={() => {
            pendingInsertAnchor.current = null;
            setAssetPickerMode(null);
          }}
        />
      )}
      {/* P2-T025: 直传的文件选择器（插入菜单"上传图片…"触发；多选）。 */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple
        className="editor-hidden-file-input"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            // P2-T032 F5：斜杠 → 上传图片的异步落点同样使用捕获的锚点。
            const anchor = pendingInsertAnchor.current;
            pendingInsertAnchor.current = null;
            void startImageUploads(Array.from(files), anchor);
          }
          e.target.value = "";
        }}
      />
      {lightbox && (
        <ImageLightbox
          target={lightbox}
          imageDisplay={imageDisplay}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
}
