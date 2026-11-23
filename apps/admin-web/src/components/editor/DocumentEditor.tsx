import {
  contentSlugHint,
  isContentSlug,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "./EditorProperties.tsx";
import { uploadEditorImage } from "../../services/adminAssetUpload.ts";
import {
  Alert,
  AlertDescription,
  Card,
  ConsoleIcon,
  DialogBody,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@docfabric/ui";
import { DatePicker } from "@docfabric/ui/components/date-picker";
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@docfabric/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import {
  AsyncState,
  ConfirmAction,
  CopyableId,
  ModalDialog,
  StatusBadge,
  formatTruncatedId,
} from "../patterns/index.ts";
import { buildDisambiguatedLabels } from "../patterns/patternHelpers.ts";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSONContent } from "@tiptap/core";
import {
  buildBlockLink,
  createAttachmentDisplayRef,
  createImageDisplayRef,
  downloadAssetContent,
  insertKinds,
  parseBlockId,
  parseInlineHighlightTarget,
  type AttachmentActions,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import {
  KdocEditor,
  type KdocAssetRequest,
  type KdocEditorHandle,
} from "@docfabric/kdoc-editor";
import { EditorIcon, type EditorIconName } from "@docfabric/kdoc-editor/react";
import { EditorSession } from "../../editor/editorSession.ts";
import { createPreviewHost } from "../../editor/previewHost.ts";
import {
  extractBodyBlockIds,
  findBodyBlock,
  readApprovedReference,
  readReferenceDraft,
  readReferenceTarget,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";

import {
  HttpEditorService,
  EditorError,
  MissingLocaleVariantError,
  type DocumentHealth,
  type EditorService,
  type ReferenceDocument,
  type Revision,
  type SaveDraft,
} from "../../services/editorService.ts";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import type { SpaceItem } from "../../types.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { AddLocaleVariantModal } from "./AddLocaleVariantModal.tsx";
import { DuplicateDocumentModal } from "./DuplicateDocumentModal.tsx";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import { DraftComparison } from "./DraftComparison.tsx";
import { useInlineDocumentLinks } from "./useInlineDocumentLinks.tsx";
import { DocumentReferencePicker } from "./DocumentReferencePicker.tsx";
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
  FixtureApiDefinitionService,
  HttpApiDefinitionService,
  type ApiDefinitionService,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type TeamService,
} from "../../services/teamService.ts";
import {
  DraftRecoveryStore,
  recoveryScope,
} from "../../editor/draftRecovery.ts";
import { exitPreviewHash, parsePreviewMode } from "../../editor/previewMode.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import "@docfabric/kdoc-editor/styles.css";

const stateNames = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};
const documentInsertKinds = [
  ...insertKinds,
  ["documentRef", "文档引用"],
] as const;

/** 文档引用面板的类型标识（图标与文字来自同一套编辑器图标）。 */
const referenceTypeMeta: Record<
  string,
  { icon: EditorIconName; label: string }
> = {
  image: { icon: "image", label: "图片 Asset" },
  snippetRef: { icon: "snippet", label: "复用片段 Snippet" },
  attachment: { icon: "paperclip", label: "附件 Asset" },
  documentRef: { icon: "file-text", label: "文档引用" },
};
const externalReferenceMeta = {
  icon: "external-link" as const,
  label: "外部引用",
};

// P8-T002 fixed diagnostic labels. The server returns the closed reason
// vocabulary; the console never invents a stronger claim than the server.
const healthReasonLabel: Record<string, string> = {
  target_unavailable: "目标不可用或不可见",
  target_archived: "目标已归档",
  target_locale_missing: "目标缺少该语言版本",
  target_unapproved: "目标尚未批准",
  anchor_missing: "锚点不存在",
  revision_missing: "修订不存在",
  revision_unapproved: "修订未批准",
  revision_invalid: "修订无效",
  asset_missing: "素材不存在",
  operation_missing: "接口操作不存在",
  external_not_checked: "外链未校验",
};
const healthReferenceLabel: Record<string, string> = {
  document_reference: "文档引用",
  snippet_reference: "片段引用",
  asset_reference: "素材引用",
  api_reference: "接口引用",
  block_link: "文档锚点",
  external_link: "外链",
};
const healthContextLabel = (
  context: DocumentHealth["contexts"][number],
): string =>
  context.kind === "working_copy"
    ? `当前草稿 · ${context.locale}`
    : `Revision #${context.revision ?? "?"} · ${context.locale}`;

export interface EditorDirtyBridge {
  isDirty: () => boolean;
  saveNow: () => Promise<boolean>;
  discardNow: () => void;
}

export function DocumentEditor({
  documentId,
  locale = "zh-CN",
  context: _context,
  projectId,
  demo = false,
  scenario = "",
  reviewIntent = false,
  embeddedInWorkspace = false,
  initialReviewMode = false,
  suspendAutoSave = false,
  spaceService: injectedSpaceService,
  writableSpaces,
  dirtyBridgeRef,
  leftToolbarSlot,
  onSelectLocale,
  onOpenMoveModal,
  onDocumentMutated,
  onDuplicated,
}: {
  documentId: string;
  locale?: string;
  context?: string | null;
  projectId: string;
  demo?: boolean;
  scenario?: string;
  /**
   * P8-T003: entered from the governance list's 发起复核 action. Opens the
   * existing exact-Revision submit confirmation; it never submits without the
   * user's confirmation and never creates a ticket or workflow.
   */
  reviewIntent?: boolean;
  embeddedInWorkspace?: boolean;
  initialReviewMode?: boolean;
  suspendAutoSave?: boolean;
  spaceService?: SpaceService;
  writableSpaces?: SpaceItem[];
  dirtyBridgeRef?: React.MutableRefObject<EditorDirtyBridge | null>;
  leftToolbarSlot?: React.ReactNode;
  onSelectLocale?: (locale: string) => void;
  onOpenMoveModal?: () => void;
  onDocumentMutated?: () => void;
  onDuplicated?: (created: ReferenceDocument) => void;
}) {
  // The URL demo journey only applies until a real Core connection exists;
  // connecting is app-wide, so the editor follows the shared credential.
  const demoMode = demo;
  const service = useMemo<EditorService>(
    () =>
      demoMode
        ? new FixtureEditorService(scenario)
        : new HttpEditorService(DEFAULT_API_BASE_URL, ""),
    [demoMode, scenario],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      injectedSpaceService ??
      (demoMode
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedSpaceService, demoMode],
  );
  // S3: the picker must use the SAME connection as the editor in real mode,
  // otherwise a fixture assetId could be written into a real KDoc.
  const assetService = useMemo<AssetService>(
    () =>
      demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const snippetService = useMemo<SnippetService>(
    () =>
      demoMode
        ? new FixtureSnippetService()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL),
    [demoMode],
  );
  const apiDefinitionService = useMemo<ApiDefinitionService>(
    () =>
      demoMode
        ? new FixtureApiDefinitionService()
        : new HttpApiDefinitionService(DEFAULT_API_BASE_URL),
    [demoMode],
  );
  const [session, setSession] = useState<EditorSession | null>(null);
  const [error, setError] = useState("");
  const [missingLocale, setMissingLocale] =
    useState<MissingLocaleVariantError | null>(null);
  const [addMissingVariantOpen, setAddMissingVariantOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [currentLocale, setCurrentLocale] = useState(locale);
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setCurrentLocale(locale);
  }, [locale]);

  const commitLocaleSwitch = useCallback(
    (newLocale: string) => {
      setCurrentLocale(newLocale);
      onSelectLocale?.(newLocale);
    },
    [onSelectLocale],
  );

  const switchLocale = useCallback(
    (newLocale: string) => {
      if (newLocale === currentLocale) return;
      if (
        session &&
        (session.dirty || session.busy || session.pendingOperation)
      ) {
        setPendingLocaleSwitch(newLocale);
        return;
      }
      commitLocaleSwitch(newLocale);
    },
    [commitLocaleSwitch, currentLocale, session],
  );

  useEffect(() => {
    let live = true;
    setLoading(true);
    setSession(null);
    setError("");
    setMissingLocale(null);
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
          const next = new EditorSession(
            service,
            snapshot,
            undefined,
            recovery,
          );
          next.setOffline(!navigator.onLine);
          setSession(next);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof MissingLocaleVariantError) {
          setMissingLocale(e);
        } else {
          setError(e.message);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [service, documentId, currentLocale, projectId, attempt, demo, scenario]);
  return (
    <main className="document-editor flex-1 min-w-0 flex flex-col overflow-hidden bg-background text-foreground">
      {!session && leftToolbarSlot && (
        <div className="editor-actionbar">{leftToolbarSlot}</div>
      )}
      {service.demo && (
        <div className="px-4 py-1 bg-warning-surface text-warning-surface-foreground text-xs border-b border-warning-border">
          演示模式 · 服务器数据仅在页面内存，本地未保存草稿使用浏览器缓存
        </div>
      )}
      {loading ? (
        <div
          role="status"
          aria-label="正在加载编辑器"
          className="animate-pulse p-12 space-y-6"
        >
          <div className="h-7 w-2/3 bg-muted rounded" />
          <div className="h-4 bg-muted rounded" />
          <div className="h-32 bg-muted rounded" />
        </div>
      ) : missingLocale ? (
        <div
          className="flex flex-1 items-center justify-center p-8"
          data-testid="missing-locale-card"
        >
          <Card className="w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                <ConsoleIcon name="translate" size={20} />
              </div>
              <div className="space-y-1">
                <h1 className="text-lg font-semibold text-foreground">
                  当前文档暂无 {missingLocale.requestedLocale} 译文
                </h1>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  所属空间：{missingLocale.spaceName} · 已有语言：
                  {missingLocale.document.variants
                    .map((v) => v.locale)
                    .join("、") || "无"}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {!missingLocale.frozen &&
                missingLocale.actions.includes("edit") && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setAddMissingVariantOpen(true)}
                    data-testid="create-missing-locale-btn"
                  >
                    <ConsoleIcon name="add" size={14} />
                    基于 {missingLocale.defaultLocale} 创建{" "}
                    {missingLocale.requestedLocale} 译文
                  </Button>
                )}
              {missingLocale.document.variants.map((v) => (
                <Button
                  key={v.locale}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => commitLocaleSwitch(v.locale)}
                >
                  切换到 {v.locale} 查看
                </Button>
              ))}
            </div>
          </Card>
          {addMissingVariantOpen && (
            <AddLocaleVariantModal
              document={missingLocale.document}
              currentLocale={missingLocale.defaultLocale}
              initialTargetLocale={missingLocale.requestedLocale}
              editorService={service}
              onClose={() => setAddMissingVariantOpen(false)}
              onCreated={(newLocale) => {
                setAddMissingVariantOpen(false);
                setMissingLocale(null);
                onDocumentMutated?.();
                commitLocaleSwitch(newLocale);
                setAttempt((x) => x + 1);
              }}
            />
          )}
        </div>
      ) : error ? (
        <div role="alert" className="p-12 space-y-5">
          <h1 className="text-xl font-semibold">无法打开文档</h1>
          <p>{error}</p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAttempt((x) => x + 1)}
            >
              重试加载
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (window.location.hash = "#/login")}
            >
              重新登录
            </Button>
          </div>
        </div>
      ) : (
        session && (
          <EditorWorkspace
            key={`${documentId}/${currentLocale}/${attempt}`}
            session={session}
            spaceService={spaceService}
            writableSpaces={writableSpaces}
            snippetService={snippetService}
            assetService={assetService}
            teamService={teamService}
            apiDefinitionService={apiDefinitionService}
            reviewIntent={reviewIntent}
            embeddedInWorkspace={embeddedInWorkspace}
            initialReviewMode={initialReviewMode}
            suspendAutoSave={suspendAutoSave}
            dirtyBridgeRef={dirtyBridgeRef}
            leftToolbarSlot={leftToolbarSlot}
            onReload={() => setAttempt((x) => x + 1)}
            onSwitchLocale={switchLocale}
            onOpenMoveModal={onOpenMoveModal}
            onDocumentMutated={onDocumentMutated}
            onDuplicated={onDuplicated}
          />
        )
      )}
      <ConfirmAction
        open={pendingLocaleSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLocaleSwitch(null);
        }}
        title="切换语言并放弃未保存更改？"
        description="切换语言将离开当前未保存草稿，本地未保存更改将丢失。建议先保存或复制需要保留的内容。"
        confirmLabel="继续切换语言"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          if (pendingLocaleSwitch) {
            commitLocaleSwitch(pendingLocaleSwitch);
          }
          setPendingLocaleSwitch(null);
        }}
      />
    </main>
  );
}

function EditorWorkspace({
  session: s,
  spaceService,
  writableSpaces,
  snippetService,
  assetService,
  teamService,
  apiDefinitionService,
  reviewIntent = false,
  embeddedInWorkspace: _embeddedInWorkspace = false,
  initialReviewMode = false,
  suspendAutoSave = false,
  dirtyBridgeRef,
  leftToolbarSlot,
  onReload,
  onSwitchLocale,
  onOpenMoveModal,
  onDocumentMutated,
  onDuplicated,
}: {
  session: EditorSession;
  spaceService: SpaceService;
  writableSpaces?: SpaceItem[];
  snippetService: SnippetService;
  assetService: AssetService;
  teamService: TeamService;
  apiDefinitionService: ApiDefinitionService;
  reviewIntent?: boolean;
  embeddedInWorkspace?: boolean;
  initialReviewMode?: boolean;
  suspendAutoSave?: boolean;
  dirtyBridgeRef?: React.MutableRefObject<EditorDirtyBridge | null>;
  leftToolbarSlot?: React.ReactNode;
  onReload: () => void;
  onSwitchLocale?: (locale: string) => void;
  onOpenMoveModal?: () => void;
  onDocumentMutated?: () => void;
  onDuplicated?: (created: ReferenceDocument) => void;
}) {
  const [, render] = useState(0);
  const refresh = useCallback(() => render((x) => x + 1), []);
  // P8-T001: Document-level governance. The roster powers the owner picker;
  // every control writes only this metadata and never the editorial state,
  // a Revision or the active Publication.
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [membersState, setMembersState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [membersAttempt, setMembersAttempt] = useState(0);
  const [govOwner, setGovOwner] = useState<string | null>(null);
  const [govReviewDate, setGovReviewDate] = useState("");
  const [govExpirationDate, setGovExpirationDate] = useState("");
  const [govSlug, setGovSlug] = useState("");
  const [govBusy, setGovBusy] = useState(false);
  const [govError, setGovError] = useState("");
  const [govSaved, setGovSaved] = useState("");
  // P8-T002: dependency health is a separate read. Its failure must not block
  // editing or saving, so it has an independent loading/error/retry state.
  const [health, setHealth] = useState<DocumentHealth | null>(null);
  const [healthState, setHealthState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [healthAttempt, setHealthAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setHealthState("loading");
    s.service
      .getHealth(s.snapshot.document.documentId)
      .then((result) => {
        if (!live) return;
        setHealth(result);
        setHealthState("ready");
      })
      .catch(() => {
        if (!live) return;
        setHealth(null);
        setHealthState("error");
      });
    return () => {
      live = false;
    };
  }, [s, healthAttempt]);
  useEffect(() => {
    let live = true;
    setMembersState("loading");
    teamService
      .listProjectMembers(s.snapshot.document.projectId, { limit: 100 })
      .then((result) => {
        if (!live) return;
        setMembers(result.items);
        setMembersState("ready");
      })
      .catch(() => {
        if (live) setMembersState("error");
      });
    return () => {
      live = false;
    };
  }, [teamService, s, membersAttempt]);
  useEffect(() => {
    const governance = s.governance.value;
    setGovOwner(governance.ownerUserId);
    setGovReviewDate(governance.reviewDate ?? "");
    setGovExpirationDate(governance.expirationDate ?? "");
    setGovSlug(governance.slug ?? "");
    setGovError("");
    setGovSaved("");
  }, [s]);
  const governance = s.governance.value;
  const governanceFieldsId = useId();
  const governanceDirty =
    govSlug !== (governance.slug ?? "") ||
    govOwner !== governance.ownerUserId ||
    govReviewDate !== (governance.reviewDate ?? "") ||
    govExpirationDate !== (governance.expirationDate ?? "");
  const saveGovernance = async () => {
    if (govSlug !== (governance.slug ?? "") && !isContentSlug(govSlug)) {
      setGovError(contentSlugHint);
      return;
    }
    setGovBusy(true);
    setGovError("");
    setGovSaved("");
    try {
      await s.updateGovernance({
        ownerUserId: govOwner,
        reviewDate: govReviewDate || null,
        expirationDate: govExpirationDate || null,
        slug: govSlug !== (governance.slug ?? "") ? govSlug : undefined,
      });
      setGovSaved("治理设置已保存");
      onDocumentMutated?.();
      refresh();
    } catch (error) {
      setGovError((error as Error).message);
      refresh();
    } finally {
      setGovBusy(false);
    }
  };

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
  // P2-T034：snippetRef/documentRef 的显示期解析上下文（与 imageDisplay
  // 同款稳定 ref：扩展工厂闭包始终读最新连接，不随渲染重建）。
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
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
  const [focus, setFocus] = useState(false);
  const properties = useEditorProperties(!focus);
  const [modal, setModal] = useState<
    | "submit"
    | "archive"
    | "history"
    | "compare"
    | "version_picker"
    | "add_variant"
    | "duplicate"
    | "edit_reference"
    | null
  >(null);
  const [assetPickerMode, setAssetPickerMode] = useState<
    "insert" | "replace" | "insert-attachment" | "replace-attachment" | null
  >(null);
  // P8-T003 governance review intent: open the existing submit confirmation
  // once, or state exactly why this context cannot start a review. No service
  // call happens before the user confirms in the dialog.
  const [reviewIntentHandled, setReviewIntentHandled] = useState(false);
  const [reviewIntentNotice, setReviewIntentNotice] = useState("");
  useEffect(() => {
    if (!reviewIntent || reviewIntentHandled) return;
    setReviewIntentHandled(true);
    if (s.canSubmit && !s.blocked && !s.offline) {
      setModal("submit");
      return;
    }
    setReviewIntentNotice(
      s.snapshot.frozen
        ? "当前文档、空间或项目已归档，不能发起复核。"
        : !s.writable
          ? "当前账号对这篇文档只有只读权限，不能发起复核。"
          : s.offline
            ? "当前处于离线状态，联网后才能发起复核。"
            : "当前编校状态或账号权限不允许提审，不能发起复核。",
    );
  }, [
    reviewIntent,
    reviewIntentHandled,
    s.canSubmit,
    s.blocked,
    s.offline,
    s.writable,
    s.snapshot.frozen,
  ]);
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
  // P8-T008 governance locate: inline target context (referenceType/targetId/
  // anchor) parsed next to blockId; the editor highlights the exact link text
  // or documentRef node inside the flashing block, falling back to the plain
  // block highlight when nothing matches. Memoized on the hash so unrelated
  // re-renders keep a stable object identity — the editor's flash effect
  // depends on it and must not restart on every keystroke-driven render.
  const highlightInlineTarget = useMemo(
    () => parseInlineHighlightTarget(window.location.hash),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the hash is the reactive input; WorkspaceSlot re-renders this tree on hashchange
    [window.location.hash],
  );
  const exitPreview = useCallback(() => {
    window.location.hash = exitPreviewHash(window.location.hash);
  }, []);
  const [viewMode, setViewMode] = useState<"editor" | "review">(
    initialReviewMode || hashParams.get("mode") === "review"
      ? "review"
      : "editor",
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
  const [notice, setNotice] = useState("");
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [replaceServerConfirmOpen, setReplaceServerConfirmOpen] =
    useState(false);
  const [pendingLeaveHash, setPendingLeaveHash] = useState<string | null>(null);
  const allowLeaveRef = useRef(false);
  const [referencePicker, setReferencePicker] = useState<{
    referenceId?: string;
  } | null>(null);
  const [referenceLocales, setReferenceLocales] = useState<{
    documentId: string;
    locales: string[];
  } | null>(null);
  const openingReference = useRef<AbortController | null>(null);
  useEffect(() => () => openingReference.current?.abort(), []);
  const titleRef = useRef<HTMLInputElement>(null);
  const kdocRef = useRef<KdocEditorHandle>(null);
  const latestValueRef = useRef<JSONContent>(s.content());
  const [resetGeneration, setResetGeneration] = useState(0);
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
  const [refTargetNames, setRefTargetNames] = useState<Record<string, string>>(
    {},
  );
  const refNameLookups = useRef(new Set<string>());
  useEffect(() => {
    let active = true;
    const locale = s.snapshot.draft.value.locale;
    const projectId = s.snapshot.document.projectId;
    for (const ref of documentReferences) {
      if (ref.assetId) {
        const key = `asset:${ref.assetId}`;
        if (!refNameLookups.current.has(key)) {
          refNameLookups.current.add(key);
          void assetService
            .getAsset(ref.assetId)
            .then((res) => {
              if (!active || !res.value.name) return;
              setRefTargetNames((prev) => ({ ...prev, [key]: res.value.name }));
            })
            .catch(() => {});
        }
      }
      if (ref.snippetId) {
        const key = `snippet:${ref.snippetId}`;
        if (!refNameLookups.current.has(key)) {
          refNameLookups.current.add(key);
          void snippetService
            .getSnippet(ref.snippetId)
            .then((res) => {
              if (!active || !res.value.name) return;
              setRefTargetNames((prev) => ({ ...prev, [key]: res.value.name }));
            })
            .catch(() => {});
        }
      }
      if (ref.documentId) {
        const key = `doc:${ref.documentId}`;
        if (!refNameLookups.current.has(key)) {
          refNameLookups.current.add(key);
          void s.service
            .getDocument(ref.documentId, { projectId })
            .then((res) => {
              if (!active) return;
              const title =
                res.value.variants.find((variant) => variant.locale === locale)
                  ?.title || res.value.variants[0]?.title;
              if (title) {
                setRefTargetNames((prev) => ({ ...prev, [key]: title }));
              }
            })
            .catch(() => {});
        }
      }
      if (ref.apiDefinitionId) {
        const key = `api:${ref.apiDefinitionId}`;
        if (!refNameLookups.current.has(key)) {
          refNameLookups.current.add(key);
          void apiDefinitionService
            .getApiDefinition(ref.apiDefinitionId)
            .then((res) => {
              if (!active || !res.value.name) return;
              setRefTargetNames((prev) => ({ ...prev, [key]: res.value.name }));
            })
            .catch(() => {});
        }
      }
    }
    return () => {
      active = false;
    };
  }, [
    documentReferences,
    assetService,
    snippetService,
    apiDefinitionService,
    s,
  ]);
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
    if (!dirtyBridgeRef) return;
    dirtyBridgeRef.current = {
      isDirty: () => s.dirty || s.busy || s.pendingOperation,
      saveNow: async () => {
        try {
          await s.save();
          if (!s.dirty && !s.blocked && !s.error) {
            onDocumentMutated?.();
            refresh();
            return true;
          }
          refresh();
          return false;
        } catch (e) {
          setNotice(e instanceof Error ? e.message : "保存失败");
          refresh();
          return false;
        }
      },
      discardNow: () => {
        allowLeaveRef.current = true;
        if (!s.savingDraft && !s.busy && !s.pendingOperation) {
          s.discardLocalCache();
        }
        s.dirty = false;
      },
    };
    return () => {
      dirtyBridgeRef.current = null;
    };
  }, [dirtyBridgeRef, s, refresh, onDocumentMutated]);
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
    if (
      suspendAutoSave ||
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
      void run(async () => {
        await s.save();
        if (!s.dirty) onDocumentMutated?.();
      });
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
      if (allowLeaveRef.current) {
        allowLeaveRef.current = false;
        acceptedHash = window.location.hash;
        return;
      }
      if (window.location.hash !== acceptedHash && pending()) {
        const targetHash = window.location.hash;
        history.replaceState(null, "", acceptedHash);
        event.stopImmediatePropagation();
        setPendingLeaveHash(targetHash);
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
        !document.querySelector('[role="dialog"], [role="alertdialog"], dialog')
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
  // Preview disables every editing affordance: title input and the engine's
  // editing chrome all key off this single flag.
  const disabled =
    previewMode ||
    !s.writable ||
    s.busy ||
    s.pendingOperation ||
    s.recoveryPending;
  const d = s.snapshot.draft.value;
  const projectId = s.snapshot.document.projectId;
  const inlineLinks = useInlineDocumentLinks(
    s.service,
    projectId,
    s.snapshot.draft.value.locale,
    !disabled && !previewMode,
    () => ({
      documentId: s.snapshot.document.documentId,
      title: s.draft.title,
      locale: s.snapshot.draft.value.locale,
      spaceName: s.snapshot.spaceName,
      body: latestValueRef.current,
    }),
  );
  const resolveReference = async (
    documentId: string,
    blockId: string | undefined,
    locale: string,
    signal: AbortSignal,
  ) => {
    const document = await readReferenceTarget(
      s.service,
      projectId,
      documentId,
      signal,
    );
    const variant = referenceVariant(document, locale);
    const translatedTitle = document.variants[0];
    const baseTitle =
      variant?.title ??
      (translatedTitle
        ? `${translatedTitle.title} (${translatedTitle.locale})`
        : documentId);
    const bodyHasBlock = (body: unknown) =>
      Boolean(blockId && extractBodyBlockIds(body).has(blockId));
    const excerptFrom = (body: unknown, source: ReferenceSectionSource) => {
      const block = blockId ? findBodyBlock(body, blockId) : null;
      return block
        ? { content: block.content, source, locale }
        : (null as null | {
            content: import("@docfabric/kdoc-renderer").KDocNode[];
            source: ReferenceSectionSource;
            locale: string;
          });
    };
    const bindingIssue = "该块包含素材、片段或其他引用，不能作为段落摘录。";
    const isSelf =
      documentId === s.snapshot.document.documentId && locale === d.locale;
    if (isSelf) {
      const title = s.draft.title || baseTitle;
      if (!blockId) {
        return {
          title,
          issue: undefined,
          excerpt: null,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: true,
        };
      }
      const liveExcerpt = excerptFrom(latestValueRef.current, "live");
      if (liveExcerpt) {
        return {
          title,
          issue: undefined,
          excerpt: liveExcerpt,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: true,
        };
      }
      const approved = await readApprovedReference(
        s.service,
        document,
        locale,
        signal,
      );
      const approvedExcerpt = approved
        ? excerptFrom(approved.body, "approved")
        : null;
      if (approvedExcerpt) {
        return {
          title,
          issue: undefined,
          excerpt: approvedExcerpt,
          warning: "当前草稿中不存在该块，预览显示已批准修订内容。",
          revision: approved,
          document,
          variant,
          inLiveSelf: false,
        };
      }
      if (
        bodyHasBlock(latestValueRef.current) ||
        (approved && bodyHasBlock(approved.body))
      ) {
        return {
          title,
          issue: bindingIssue,
          excerpt: null,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: false,
        };
      }
      return {
        title,
        issue: "当前草稿中找不到目标块",
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (!blockId) {
      return {
        title: baseTitle,
        issue: undefined,
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    const approved = await readApprovedReference(
      s.service,
      document,
      locale,
      signal,
    );
    const approvedExcerpt = approved
      ? excerptFrom(approved.body, "approved")
      : null;
    if (approvedExcerpt) {
      return {
        title: baseTitle,
        issue: undefined,
        excerpt: approvedExcerpt,
        warning: undefined,
        revision: approved,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (approved && bodyHasBlock(approved.body)) {
      return {
        title: baseTitle,
        issue: bindingIssue,
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    const draft = await readReferenceDraft(s.service, document, locale, signal);
    const draftExcerpt = draft ? excerptFrom(draft.body, "draft") : null;
    if (draftExcerpt) {
      return {
        title: `${baseTitle}（草稿块）`,
        issue: undefined,
        excerpt: draftExcerpt,
        warning: approved
          ? "该块只在最新草稿中；批准前站点发布时摘录不可用。"
          : "目标文档尚未批准；站点发布时该摘录不可用，批准后可发布。",
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (draft && bodyHasBlock(draft.body)) {
      return {
        title: baseTitle,
        issue: bindingIssue,
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    return {
      title: baseTitle,
      issue: !variant ? `${locale} 语言变体不可用` : "目标文档中找不到目标块",
      excerpt: null,
      warning: undefined,
      revision: null as Revision | null,
      document,
      variant,
      inLiveSelf: false,
    };
  };
  const openReference = async (
    documentId: string,
    blockId?: string,
    locale = d.locale,
  ) => {
    if (
      documentId === s.snapshot.document.documentId &&
      locale === d.locale &&
      blockId &&
      extractBodyBlockIds(latestValueRef.current).has(blockId) &&
      kdocRef.current?.scrollToBlock(blockId)
    ) {
      return;
    }
    openingReference.current?.abort();
    const { signal } = (openingReference.current = new AbortController());
    setNotice("");
    try {
      if (s.offline || !navigator.onLine)
        throw new Error("网络离线，当前草稿已保留。");
      if (s.dirty && s.blocked)
        throw new Error(s.error || "请先处理当前草稿的保存问题。");
      if (s.busy || s.pendingOperation || s.recoveryPending)
        throw new Error("请先完成当前草稿的操作。");
      let target = await resolveReference(documentId, blockId, locale, signal);
      if (signal.aborted) return;
      if (target.issue) throw new Error(target.issue);
      if (!target.variant) {
        setReferenceLocales({
          documentId,
          locales: target.document.variants.map((variant) => variant.locale),
        });
        return;
      }
      if (s.dirty) {
        await s.save();
        if (signal.aborted) return;
        if (s.dirty)
          throw new Error("草稿仍有未保存的修改，请保存后再打开目标。");
        target = await resolveReference(documentId, blockId, locale, signal);
      }
      if (signal.aborted) return;
      if (target.issue || !target.variant)
        throw new Error(target.issue ?? referenceUnavailable);
      if (
        s.dirty ||
        s.busy ||
        s.pendingOperation ||
        s.recoveryPending ||
        s.offline
      )
        throw new Error("当前草稿尚未同步，请保存后再打开目标。");
      const route = buildBlockLink({
        projectId,
        documentId,
        locale,
        blockId,
        demo: s.service.demo,
      });
      window.location.hash = target.revision
        ? `${route}&mode=review&revision=${target.revision.revision}&view=full`
        : route;
    } catch (error) {
      if (signal.aborted) return;
      setNotice(
        error instanceof EditorError &&
          [401, 403, 404].includes(error.status) &&
          !s.blocked
          ? referenceUnavailable
          : error instanceof Error
            ? error.message
            : "无法打开目标。",
      );
    } finally {
      if (!signal.aborted) refresh();
    }
  };
  previewHost.current = {
    ...createPreviewHost({
      locale: d.locale,
      projectId,
      assetService,
      editorService: s.service,
      snippetService,
    }),
    documentReferences: {
      refreshMs: referenceRefreshMs,
      resolve: (documentId, blockId, signal) =>
        resolveReference(documentId, blockId, d.locale, signal),
      open: openReference,
      replace(referenceId) {
        if (!disabled) setReferencePicker({ referenceId });
      },
      remove(referenceId) {
        if (!disabled) kdocRef.current?.changeDocumentRef(referenceId);
      },
    },
  };
  const copyBlockLink = (blockId: string) => {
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
    })();
  };
  const handleAssetPicked = ({
    assetId,
    altText,
    assetVersion,
    mediaType,
    width,
    height,
  }: AssetPickerResult) => {
    const handle = kdocRef.current;
    const sizeHint = { mediaType, width, height };
    if (assetPickerMode === "insert") {
      handle?.insertImage(assetId, altText, assetVersion, sizeHint);
    } else if (assetPickerMode === "insert-attachment") {
      handle?.insertAttachment(assetId);
    } else if (
      assetPickerMode === "replace-attachment" &&
      selectedRef &&
      typeof selectedRef.id === "string"
    ) {
      handle?.replaceAsset(selectedRef.id, assetId);
    } else if (
      assetPickerMode === "replace" &&
      selectedRef &&
      typeof selectedRef.id === "string"
    ) {
      handle?.replaceAsset(
        selectedRef.id,
        assetId,
        altText,
        assetVersion,
        sizeHint,
      );
    }
    setAssetPickerMode(null);
  };
  /** 引用片段：项目内取第一个带已批准修订的片段，固定到精确修订。 */
  const pickSnippetRef = () => {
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
      kdocRef.current?.insertSnippetRef(chosen.snippetId, chosen.revision);
    })();
  };
  /** 显式升级：只改本 WorkingCopy 内该 snippetRef 的修订号。 */
  const updateSnippetRefRevision = (blockId: unknown, revision: number) => {
    kdocRef.current?.updateSnippetRevision(blockId, revision);
  };
  const requestAsset = (request: KdocAssetRequest) => {
    if (request.mode === "insert") {
      setAssetPickerMode(
        request.kind === "image" ? "insert" : "insert-attachment",
      );
      return;
    }
    setSelectedRef({
      type: request.kind,
      id: request.blockId ?? undefined,
      assetId: request.assetId,
      altText: request.altText,
    });
    setAssetPickerMode(
      request.kind === "image" ? "replace" : "replace-attachment",
    );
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
    setDiscardConfirmOpen(true);
  };
  const confirmDiscard = () => {
    setDiscardConfirmOpen(false);
    setModal(null);
    s.discardLocalCache();
    onReload();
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
        highlightBlockId={highlightBlockId}
        highlightInlineTarget={highlightInlineTarget}
        leftHeaderSlot={leftToolbarSlot}
        onBack={() => {
          setViewMode("editor");
          setSelectedReviewRev(undefined);
          setSelectedBaseRev(undefined);
          setSelectedReviewView("diff");
          if (
            window.location.hash.includes("/review") ||
            window.location.hash.includes("mode=review")
          ) {
            window.location.hash = window.location.hash
              .replace(/\/review(?=[?#]|$)/, "")
              .replace(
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
    <div className="editor-workspace console-palette flex min-h-0 flex-1 flex-col">
      {reviewIntentNotice && (
        <div
          role="status"
          data-testid="governance-review-blocked"
          className="border-b border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
        >
          {reviewIntentNotice}
        </div>
      )}
      <div className="editor-actionbar">
        {leftToolbarSlot && (
          <>
            {leftToolbarSlot}
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        {!previewMode && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="撤销"
              title="撤销"
              disabled={disabled || !kdocRef.current?.canUndo()}
              onClick={() => kdocRef.current?.undo()}
            >
              <ConsoleIcon name="undo" size={14} className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="重做"
              title="重做"
              disabled={disabled || !kdocRef.current?.canRedo()}
              onClick={() => kdocRef.current?.redo()}
            >
              <ConsoleIcon name="redo" size={14} className="size-3.5" />
            </Button>
          </>
        )}
        <Button
          variant={focus ? "secondary" : "ghost"}
          size="xs"
          aria-pressed={focus}
          onClick={() => setFocus(!focus)}
        >
          专注
        </Button>
        <span className="flex-1" />
        {!previewMode && (
          <>
            <Button
              variant="ghost"
              size="xs"
              disabled={disabled || s.blocked || s.offline || !s.dirty}
              onClick={() =>
                void run(async () => {
                  await s.save();
                  if (!s.dirty) onDocumentMutated?.();
                })
              }
            >
              保存草稿
            </Button>
            <Button
              variant="default"
              size="xs"
              disabled={disabled || !s.canSubmit || s.blocked || s.offline}
              onClick={() => setModal("submit")}
            >
              提交审核
            </Button>
          </>
        )}
        {s.isInReview && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setSelectedReviewRev(s.reviewRevision ?? undefined);
              setSelectedReviewView("diff");
              setViewMode("review");
            }}
          >
            审阅修订
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => void historyOpen()}>
          修订历史
        </Button>
        {!previewMode && (
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled || s.blocked || s.offline}
            onClick={() => setModal("archive")}
          >
            归档
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="更多文档操作"
              data-testid="editor-more-menu"
            >
              <ConsoleIcon name="more_horiz" size={14} />
              更多
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem
              disabled={s.offline}
              onSelect={() => setModal("duplicate")}
            >
              <ConsoleIcon name="content_copy" size={14} />
              复制文档
            </DropdownMenuItem>
            {onOpenMoveModal && s.writable && (
              <DropdownMenuItem onSelect={onOpenMoveModal}>
                <ConsoleIcon name="drive_file_move" size={14} />
                移动位置
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                const hash = buildSpaceDocHash({
                  projectId: s.snapshot.document.projectId,
                  spaceId: s.snapshot.document.spaceId,
                  documentId: s.snapshot.document.documentId,
                  locale: d.locale,
                  demo: s.service.demo ? "editor" : false,
                });
                const url = `${window.location.origin}${window.location.pathname}#${hash}`;
                void navigator.clipboard?.writeText(url).catch(() => undefined);
                setNotice("已复制文档链接");
              }}
            >
              <ConsoleIcon name="link" size={14} />
              复制文档链接
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {!focus && <EditorPropertiesToggle panel={properties} />}
      </div>
      {previewMode && (
        <div
          role="status"
          data-testid="preview-banner"
          className="p-3 bg-muted text-foreground text-sm border-b border-border flex flex-wrap items-center gap-x-3 gap-y-1"
        >
          <span>
            只读预览 ·
            当前草稿内容（最新工作副本），非发布快照；发布预览由站点构建提供
          </span>
          <Button variant="outline" size="xs" onClick={exitPreview}>
            退出预览 (Esc)
          </Button>
        </div>
      )}
      {!previewMode && s.cacheWarning && (
        <Alert
          variant="warning"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>{s.cacheWarning}</AlertDescription>
        </Alert>
      )}
      {s.offline && (
        <Alert
          variant="warning"
          role="status"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>
            离线 · 自动保存暂停，联网后需核对服务器草稿
          </AlertDescription>
        </Alert>
      )}
      {!previewMode && s.recoveryPending && (
        <Alert
          role="alert"
          className="rounded-none border-x-0 border-t-0 bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="restore" size={16} />
          <AlertDescription className="w-full space-y-2">
            <p className="font-medium">
              发现本地未保存草稿。请明确选择恢复或丢弃；未自动覆盖服务器内容。
            </p>
            <div className="space-y-1.5">
              {s.recoveries.map((r) => (
                <div
                  key={r.writer}
                  className="flex flex-wrap items-center gap-2 text-xs"
                >
                  <span>
                    {new Date(r.savedAt).toLocaleString()} · 第 {r.generation}{" "}
                    代 · {r.draft.title}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!s.writable}
                    onClick={() => {
                      s.restore(r);
                      latestValueRef.current = s.content();
                      setResetGeneration((value) => value + 1);
                      refresh();
                      void compare();
                    }}
                  >
                    恢复并比较
                  </Button>
                </div>
              ))}
            </div>
            <Button
              variant="outline"
              size="xs"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              onClick={discard}
            >
              丢弃缓存并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {(s.error || notice || s.blocked) && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="w-full flex flex-wrap items-center gap-2">
            <span>{s.error || notice || "保存已暂停，请比较服务器草稿"}</span>
            <Button
              variant="outline"
              size="xs"
              disabled={s.savingDraft || s.busy || s.pendingOperation}
              onClick={() => void compare()}
            >
              比较服务器草稿
            </Button>
            {s.pendingArchive ? (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retryArchive());
                }}
              >
                重试同一归档
              </Button>
            ) : s.pendingSubmission ? (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retrySubmit());
                }}
              >
                重试同一提审
              </Button>
            ) : (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retrySave());
                }}
              >
                用原基准重试保存
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              disabled={s.savingDraft || s.busy || s.pendingOperation}
              onClick={discard}
            >
              放弃本地并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!s.writable && (
        <Alert
          role="status"
          className="rounded-none border-x-0 border-t-0 bg-muted text-muted-foreground"
        >
          <ConsoleIcon name="lock" size={16} />
          <AlertDescription>
            {s.snapshot.frozen
              ? "已归档 · 文档、空间或项目已冻结，只读查看"
              : "只读 · 当前没有编辑权限"}
          </AlertDescription>
        </Alert>
      )}
      <div className="editor-columns flex-1 flex min-h-0 overflow-hidden">
        <section
          className="editor-canvas flex-1 min-w-0 overflow-y-auto"
          aria-label="文档编辑区域"
        >
          <div className="editor-page mx-auto max-w-[924px] px-10 py-9">
            <header className="mb-8 border-b border-border pb-6">
              {/* 文档顶部多语言切换条 */}
              <div
                className="mb-4 flex flex-wrap items-center gap-1.5"
                data-testid="editor-locale-bar"
              >
                <span className="mr-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <ConsoleIcon name="translate" size={14} />
                  语言：
                </span>
                {s.snapshot.document.variants.map((v) => {
                  const active = v.locale === d.locale;
                  return (
                    <Button
                      key={v.locale}
                      type="button"
                      size="xs"
                      variant={active ? "secondary" : "outline"}
                      onClick={() => {
                        if (!active) onSwitchLocale?.(v.locale);
                      }}
                      className={
                        active
                          ? "border-primary/40 bg-accent text-accent-foreground font-medium"
                          : "text-xs"
                      }
                      data-testid={`locale-tab-${v.locale}`}
                    >
                      {v.locale} · {stateNames[v.editorialState]}
                      {v.approvedRevision ? ` #${v.approvedRevision}` : ""}
                    </Button>
                  );
                })}
                {s.writable && !previewMode && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="border border-dashed border-border text-primary hover:bg-accent"
                    onClick={() => setModal("add_variant")}
                    data-testid="header-add-locale-btn"
                  >
                    <ConsoleIcon name="add" size={13} />
                    添加语言
                  </Button>
                )}
              </div>
              <div
                className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-4"
                aria-live="polite"
              >
                <StatusBadge
                  tone={
                    s.snapshot.editorial.value.editorialState === "approved"
                      ? "success"
                      : s.snapshot.editorial.value.editorialState ===
                          "in_review"
                        ? "info"
                        : s.snapshot.editorial.value.editorialState === "draft"
                          ? "warning"
                          : "neutral"
                  }
                >
                  {stateNames[s.snapshot.editorial.value.editorialState]}
                </StatusBadge>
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
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      onClick={() => {
                        setSelectedReviewRev(s.reviewRevision ?? undefined);
                        // Keep the historical diff default for this entry.
                        setSelectedReviewView("diff");
                        setViewMode("review");
                      }}
                      className="text-xs text-primary hover:underline font-semibold"
                    >
                      待审修订 #{s.reviewRevision} (审阅差异)
                    </Button>
                  </>
                )}
              </div>
              <Input
                ref={titleRef}
                aria-label="文档标题"
                className="editor-title h-auto w-full border-0 bg-transparent px-0 text-3xl font-bold tracking-tight text-foreground shadow-none outline-none"
                value={s.draft.title}
                disabled={disabled}
                onChange={(e) => {
                  try {
                    s.change(e.target.value, latestValueRef.current);
                  } catch {
                    /* report inline */
                  }
                  refresh();
                }}
              />
              <p className="text-xs text-muted-foreground mt-4">
                {s.snapshot.spaceName} /{" "}
                {s.snapshot.document.ancestorPath?.length
                  ? s.snapshot.document.ancestorPath
                      .map((ancestor) => ancestor.title)
                      .join(" / ")
                  : "空间根目录"}
              </p>
            </header>
            <KdocEditor
              {...inlineLinks.editorProps}
              ref={kdocRef}
              value={s.content()}
              onChange={(value) => {
                latestValueRef.current = value;
                try {
                  s.change(s.draft.title, value);
                } catch {
                  /* report inline */
                }
                refresh();
              }}
              editable={!disabled}
              mode={previewMode ? "preview" : "edit"}
              chrome={{ toc: true }}
              resetKey={resetGeneration}
              imageDisplay={imageDisplay}
              attachmentDisplay={attachmentDisplay}
              attachmentActions={attachmentActionsRef}
              previewHost={previewHost}
              insertKinds={documentInsertKinds}
              snippetApproved={snippetApproved}
              ariaLabel="文档正文"
              locale={s.snapshot.draft.value.locale}
              uploadImage={(file) =>
                uploadEditorImage(
                  assetService,
                  s.snapshot.document.projectId,
                  file,
                )
              }
              onRequestAsset={requestAsset}
              onRequestDocumentRef={() => setReferencePicker({})}
              onRequestSnippetRef={() => pickSnippetRef()}
              onCopyBlockLink={copyBlockLink}
              onDownloadAttachment={downloadAttachment}
              highlightBlockId={highlightBlockId}
              highlightInlineTarget={highlightInlineTarget}
              emptyHint="从这里开始。输入内容，或输入 “/” 插入内容…"
            />
          </div>
        </section>
        <EditorProperties panel={properties} title="文档属性">
          {/* SECTION 1: 基础状态 */}
          <div className="space-y-4 mb-6">
            <div className="editor-properties-label">基础状态</div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">编校状态</span>
              <span
                data-testid="editorial-badge"
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                  s.snapshot.frozen ||
                  s.snapshot.editorial.value.editorialState === "archived"
                    ? "bg-muted text-muted-foreground border-border"
                    : s.snapshot.editorial.value.editorialState === "in_review"
                      ? "bg-info-surface text-info-surface-foreground border-info-border"
                      : s.snapshot.editorial.value.editorialState === "approved"
                        ? "bg-success-surface text-success-surface-foreground border-success-border"
                        : "bg-warning-surface text-warning-surface-foreground border-warning-border"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                    s.snapshot.frozen ||
                    s.snapshot.editorial.value.editorialState === "archived"
                      ? "bg-muted-foreground"
                      : s.snapshot.editorial.value.editorialState ===
                          "in_review"
                        ? "bg-info"
                        : s.snapshot.editorial.value.editorialState ===
                            "approved"
                          ? "bg-success"
                          : "bg-warning"
                  }`}
                />
                {stateNames[s.snapshot.editorial.value.editorialState] ??
                  "草稿"}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">工作副本基准</span>
              <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
                {s.snapshot.draft.value.approvedRevision
                  ? `修订 #${s.snapshot.draft.value.approvedRevision}`
                  : "无 (初始草稿)"}
              </span>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">语言变体</span>
                <span className="font-semibold text-foreground">
                  {d.locale}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 mt-1">
                {s.snapshot.document.variants.map((v) => (
                  <Button
                    variant={v.locale === d.locale ? "secondary" : "outline"}
                    size="xs"
                    key={v.locale}
                    type="button"
                    disabled={v.locale === d.locale}
                    className={
                      v.locale === d.locale
                        ? "bg-accent text-accent-foreground border-primary/40 font-medium cursor-default"
                        : "text-xs"
                    }
                    onClick={() => onSwitchLocale?.(v.locale)}
                  >
                    {v.locale}
                    {v.locale === d.locale && " (当前)"}
                  </Button>
                ))}
              </div>
              {s.writable && (
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  className="w-full mt-2 border-dashed text-primary hover:bg-accent"
                  onClick={() => setModal("add_variant")}
                >
                  + 添加语言变体
                </Button>
              )}
            </div>
          </div>

          {/* SECTION 2: 空间与位置 */}
          <div className="h-px bg-border mb-6" />
          <div
            className="space-y-3 mb-6"
            data-testid="editor-properties-location"
          >
            <div className="flex items-center justify-between">
              <span className="editor-properties-label">空间与位置</span>
            </div>
            <div className="p-2.5 rounded-lg bg-muted/50 border border-border space-y-2 text-xs">
              <div className="space-y-0.5">
                <div className="text-[11px] text-muted-foreground">
                  所属知识空间
                </div>
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <ConsoleIcon
                    name="folder_shared"
                    size={14}
                    className="text-primary"
                  />
                  <span>{s.snapshot.spaceName}</span>
                </div>
              </div>
              <div className="space-y-0.5 pt-1 border-t border-border/60">
                <div className="text-[11px] text-muted-foreground">
                  目录树路径
                </div>
                <div className="text-foreground leading-relaxed">
                  {s.snapshot.document.ancestorPath?.length
                    ? s.snapshot.document.ancestorPath
                        .map((a) => a.title)
                        .join(" / ")
                    : "空间根目录"}
                </div>
              </div>
            </div>
            {onOpenMoveModal && s.writable && (
              <Button
                variant="outline"
                size="xs"
                type="button"
                disabled={s.busy}
                className="w-full"
                onClick={onOpenMoveModal}
              >
                <ConsoleIcon name="drive_file_move" size={14} />
                移动位置
              </Button>
            )}
            <p className="text-[11px] text-muted-foreground leading-tight">
              每篇文档唯一归属于一个知识空间及单一树节点位置；结构不形成独立
              ACL。
            </p>
          </div>

          {/* SECTION 3: 元数据与分类 */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-4 mb-6 text-xs">
            <div className="editor-properties-label">元数据与分类</div>
            <div className="space-y-1">
              <label className="text-muted-foreground block font-medium">
                目标受众
              </label>
              <Select
                value={s.draft.audience}
                disabled={!s.writable || s.busy}
                onValueChange={(value) => {
                  s.setAudience(value as SaveDraft["audience"]);
                  refresh();
                }}
              >
                <SelectTrigger
                  aria-label="目标受众"
                  className="w-full bg-surface text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Customer">Customer (产品客户)</SelectItem>
                  <SelectItem value="Public">Public (对外公开)</SelectItem>
                  <SelectItem value="Partner">Partner (合作伙伴)</SelectItem>
                  <SelectItem value="Internal">Internal (内部全员)</SelectItem>
                  <SelectItem value="Private">Private (仅限私密)</SelectItem>
                </SelectContent>
              </Select>
              <div className="text-[11px] text-muted-foreground">
                受众为内容分类，非 RBAC 访问权限
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-muted-foreground block font-medium">
                  适用产品版本
                </label>
                {s.writable && (
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    disabled={s.busy}
                    className="text-[11px] text-primary hover:underline disabled:opacity-40"
                    onClick={() => setModal("version_picker")}
                  >
                    + 添加版本
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {s.draft.applicableProductVersionIds.length === 0 ? (
                  <span className="text-muted-foreground text-xs italic">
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
                        className="inline-flex items-center bg-muted text-foreground px-2 py-0.5 rounded text-xs border border-border font-mono"
                      >
                        {label}
                        {s.writable && (
                          <Button
                            variant="ghost"
                            size="xs"
                            type="button"
                            disabled={s.busy}
                            aria-label={`移除版本 ${label}`}
                            className="ml-1.5 h-auto p-0.5 text-muted-foreground hover:text-destructive-surface-foreground disabled:opacity-40"
                            onClick={() => {
                              s.removeApplicableProductVersion(vid);
                              refresh();
                            }}
                          >
                            <EditorIcon name="x" size={10} />
                          </Button>
                        )}
                      </span>
                    );
                  })
                )}
              </div>
              <div className="text-[11px] text-muted-foreground">
                产品默认版本仅影响新建文档初始值，不更改既有适用版本
              </div>
            </div>
          </div>

          {/* SECTION 4: 治理与复审（P8-T001） */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-3 mb-6 text-xs" aria-label="治理与复审">
            <div className="flex items-start justify-between gap-2">
              <span className="editor-properties-label">治理与复审</span>
              <div className="flex flex-wrap justify-end gap-1">
                {governance.needsReview && (
                  <span className="inline-flex items-center rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning-surface-foreground">
                    需复核
                  </span>
                )}
                {governance.expired && (
                  <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                    已过期
                  </span>
                )}
                {governance.ownerUserId === null && (
                  <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    未指派负责人
                  </span>
                )}
                {!governance.needsReview &&
                  !governance.expired &&
                  governance.ownerUserId !== null && (
                    <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                      无需复审
                    </span>
                  )}
              </div>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              健康标记只描述潜在风险，不改变编校状态、Revision 或当前线上
              Publication，也不会自动下线。判定使用服务端 UTC 日历日
              {governance.evaluatedOn}。
            </p>
            <div className="space-y-1">
              <label
                className="block font-medium text-muted-foreground"
                htmlFor={`${governanceFieldsId}-owner`}
              >
                文档负责人
              </label>
              <Select
                value={govOwner ?? "__none"}
                disabled={!s.writable || govBusy}
                onValueChange={(value) => {
                  setGovOwner(value === "__none" ? null : value);
                  setGovSaved("");
                }}
              >
                <SelectTrigger
                  id={`${governanceFieldsId}-owner`}
                  aria-label="文档负责人"
                  className="w-full bg-surface text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">未指派负责人</SelectItem>
                  {(() => {
                    const labels = buildDisambiguatedLabels(
                      members.map((m) => ({
                        id: m.userId,
                        label: m.displayName,
                      })),
                    );
                    return members.map((member) => (
                      <SelectItem key={member.userId} value={member.userId}>
                        {labels.get(member.userId) ?? member.displayName}
                      </SelectItem>
                    ));
                  })()}
                  {govOwner !== null &&
                    !members.some((member) => member.userId === govOwner) && (
                      <SelectItem value={govOwner}>
                        已移除成员（不在当前成员名册）
                      </SelectItem>
                    )}
                </SelectContent>
              </Select>
              {membersState === "loading" && (
                <div
                  role="status"
                  className="text-[11px] text-muted-foreground"
                >
                  正在加载成员名册…
                </div>
              )}
              {membersState === "error" && (
                <div
                  role="alert"
                  className="flex items-center gap-2 text-[11px] text-destructive-surface-foreground"
                >
                  成员名册加载失败，负责人选择不可用。
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    className="text-primary underline"
                    onClick={() => setMembersAttempt((value) => value + 1)}
                  >
                    重试
                  </Button>
                </div>
              )}
              {membersState === "ready" && members.length === 0 && (
                <div className="text-[11px] text-muted-foreground">
                  当前项目暂无成员名册，仅可设为未指派。
                </div>
              )}
              <div className="text-[11px] text-muted-foreground">
                负责人元数据不授予任何权限
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label
                  htmlFor={`${governanceFieldsId}-review-date`}
                  className="block font-medium text-muted-foreground"
                >
                  复审日期
                </label>
                <DatePicker
                  id={`${governanceFieldsId}-review-date`}
                  aria-label="复审日期"
                  size="sm"
                  allowClear
                  useUtcToday
                  disabled={!s.writable || govBusy}
                  value={govReviewDate}
                  placeholder="选择日期"
                  onChange={(value) => {
                    setGovReviewDate(value);
                    setGovSaved("");
                  }}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={`${governanceFieldsId}-expiration-date`}
                  className="block font-medium text-muted-foreground"
                >
                  过期日期
                </label>
                <DatePicker
                  id={`${governanceFieldsId}-expiration-date`}
                  aria-label="过期日期"
                  size="sm"
                  allowClear
                  useUtcToday
                  disabled={!s.writable || govBusy}
                  value={govExpirationDate}
                  placeholder="选择日期"
                  onChange={(value) => {
                    setGovExpirationDate(value);
                    setGovSaved("");
                  }}
                />
              </div>
            </div>
            <div className="text-[11px] text-muted-foreground">
              复审日当天起标记为需复核；过期日当天仍有效，次日起标记为已过期。
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`${governanceFieldsId}-slug`}
                className="block font-medium text-muted-foreground"
              >
                文档 Slug
              </label>
              <Input
                id={`${governanceFieldsId}-slug`}
                aria-describedby={`${governanceFieldsId}-slug-hint`}
                value={govSlug}
                onChange={(event) => {
                  setGovSlug(event.target.value);
                  setGovSaved("");
                }}
                maxLength={maxContentSlugLength}
                disabled={!s.writable || govBusy}
                placeholder="尚未设置"
                className="h-8"
              />
              <p
                id={`${governanceFieldsId}-slug-hint`}
                className="text-[11px] text-muted-foreground"
              >
                {contentSlugHint} 修改后用于新生成的站点路由。
              </p>
            </div>
            {govError && (
              <div
                role="alert"
                className="text-[11px] text-destructive-surface-foreground"
              >
                {govError}
              </div>
            )}
            {govSaved && (
              <div
                role="status"
                className="text-[11px] text-success-surface-foreground"
              >
                {govSaved}
              </div>
            )}
            {!s.writable && (
              <div className="text-[11px] text-muted-foreground">
                {s.snapshot.frozen
                  ? "归档上下文下治理设置只读"
                  : "当前账号没有编辑权限，治理设置只读"}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button
                variant="default"
                size="xs"
                type="button"
                disabled={!s.writable || !governanceDirty || govBusy}
                onClick={() => void saveGovernance()}
              >
                {govBusy ? "保存中…" : "保存治理设置"}
              </Button>
              <Button
                variant="outline"
                size="xs"
                type="button"
                disabled={!governanceDirty || govBusy}
                onClick={() => {
                  setGovOwner(governance.ownerUserId);
                  setGovReviewDate(governance.reviewDate ?? "");
                  setGovExpirationDate(governance.expirationDate ?? "");
                  setGovSlug(governance.slug ?? "");
                  setGovError("");
                  setGovSaved("");
                }}
              >
                撤销更改
              </Button>
            </div>
          </div>

          {/* SECTION 5: 依赖健康（P8-T002） */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-3 mb-6 text-xs" aria-label="依赖健康">
            <div className="flex items-start justify-between gap-2">
              <span className="editor-properties-label">依赖健康</span>
              <div className="flex flex-wrap justify-end gap-1">
                {healthState === "ready" && health && (
                  <>
                    {health.summary.broken > 0 ? (
                      <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                        {health.summary.broken} 处坏链
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                        引用健康
                      </span>
                    )}
                    {health.summary.unverified > 0 && (
                      <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {health.summary.unverified} 条外链未校验
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              仅检测当前草稿与当前 Revision；线上 Publication
              使用固定快照，当前引用漂移不会判坏或追写旧快照。外链不做联网探测。
            </p>
            {healthState === "loading" && (
              <div role="status" className="text-[11px] text-muted-foreground">
                正在检测正文引用…
              </div>
            )}
            {healthState === "error" && (
              <div
                role="alert"
                className="flex items-center gap-2 text-[11px] text-destructive-surface-foreground"
              >
                依赖健康检测暂不可用。
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  className="text-primary underline"
                  onClick={() => setHealthAttempt((value) => value + 1)}
                >
                  重试检测
                </Button>
              </div>
            )}
            {healthState === "ready" && health && (
              <div className="space-y-2">
                <div className="text-[11px] text-muted-foreground">
                  共检测 {health.summary.references} 处引用 · 坏链{" "}
                  {health.summary.broken} · 外链未校验{" "}
                  {health.summary.unverified}
                </div>
                <div className="flex flex-wrap gap-1 text-[11px] text-muted-foreground">
                  {health.contexts.map((context) => (
                    <span
                      key={`${context.kind}-${context.locale}-${context.revision ?? ""}`}
                      className="rounded bg-muted px-1.5 py-0.5"
                    >
                      {healthContextLabel(context)}
                    </span>
                  ))}
                </div>
                {health.contexts.every(
                  (context) => context.issues.length === 0,
                ) ? (
                  <div className="text-muted-foreground text-xs italic">
                    当前草稿与当前 Revision 的引用均可解析
                  </div>
                ) : (
                  health.contexts
                    .filter((context) => context.issues.length > 0)
                    .map((context) => (
                      <div
                        key={`${context.kind}-${context.locale}-${context.revision ?? ""}`}
                        className="space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[11px] font-medium text-foreground">
                          <span>{healthContextLabel(context)}</span>
                          <span className="text-muted-foreground">
                            {context.summary.broken} 坏链
                            {context.summary.unverified > 0
                              ? ` · ${context.summary.unverified} 未校验`
                              : ""}
                          </span>
                        </div>
                        <ul className="space-y-1.5">
                          {context.issues.map((issue) => {
                            const masked =
                              issue.reason === "target_unavailable";
                            const targetLabel = masked
                              ? "不可用或无权访问的目标"
                              : issue.targetTitle?.trim() ||
                                (issue.referenceType === "external_link"
                                  ? issue.targetId
                                  : formatTruncatedId(issue.targetId));
                            const excerpt = !masked
                              ? issue.blockExcerpt?.trim() || ""
                              : "";
                            return (
                              <li
                                key={issue.pointer}
                                className="rounded-lg border border-border bg-muted/40 p-2 text-[11px]"
                                data-block-id={issue.blockId}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className={
                                      issue.status === "broken"
                                        ? "font-medium text-destructive-surface-foreground"
                                        : "font-medium text-muted-foreground"
                                    }
                                  >
                                    {healthReasonLabel[issue.reason] ??
                                      issue.reason}
                                  </span>
                                  <span className="text-muted-foreground">
                                    {healthReferenceLabel[
                                      issue.referenceType
                                    ] ?? issue.referenceType}
                                  </span>
                                </div>
                                <div className="mt-1 truncate font-medium text-foreground">
                                  {targetLabel}
                                </div>
                                {excerpt && (
                                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                                    「{excerpt}」
                                  </div>
                                )}
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                                  {!masked &&
                                    issue.referenceType !== "external_link" &&
                                    issue.targetId && (
                                      <CopyableId
                                        value={issue.targetId}
                                        label="目标 ID"
                                        truncate={{ head: 6, tail: 4 }}
                                      />
                                    )}
                                  {issue.blockId ? (
                                    <CopyableId
                                      value={issue.blockId}
                                      label="块 ID"
                                      truncate={{ head: 6, tail: 4 }}
                                    />
                                  ) : (
                                    <span className="truncate font-mono">
                                      {issue.pointer}
                                    </span>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                        {context.issuesTruncated && (
                          <div className="text-[11px] text-warning-surface-foreground">
                            仅显示前 200 条，计数仍为完整结果。
                          </div>
                        )}
                      </div>
                    ))
                )}
              </div>
            )}
            <div className="text-[11px] text-muted-foreground">
              检测只读：不改变编校状态、Revision、审核判定或当前线上
              Publication，也不会自动修复引用。
            </div>
          </div>

          {/* SECTION 4: 文档内合法引用与发布引用 */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-3 mb-6 text-xs">
            <div className="flex items-center justify-between">
              <span className="editor-properties-label">文档内合法引用</span>
              <span className="text-[11px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                精确绑定
              </span>
            </div>
            <div className="space-y-2">
              {documentReferences.length === 0 ? (
                <div className="text-muted-foreground text-xs italic">
                  正文中暂无资源引用
                </div>
              ) : (
                documentReferences.map((ref, idx) => {
                  const meta =
                    referenceTypeMeta[ref.type] ?? externalReferenceMeta;
                  return (
                    <div
                      key={ref.id ?? idx}
                      className="p-2.5 rounded-lg border border-border bg-muted/40 space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                          <EditorIcon
                            name={meta.icon}
                            size={13}
                            className="text-muted-foreground"
                          />
                          {meta.label}
                        </span>
                        {s.writable && ref.type !== "documentRef" && (
                          <div className="flex items-center gap-2">
                            {ref.type === "image" && (
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                disabled={s.busy}
                                className="text-[11px] text-primary hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setSelectedRef(ref);
                                  setAssetPickerMode("replace");
                                }}
                              >
                                更换素材
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="xs"
                              type="button"
                              disabled={s.busy}
                              className="text-[11px] text-muted-foreground hover:underline disabled:opacity-40"
                              onClick={() => {
                                setSelectedRef(ref);
                                setModal("edit_reference");
                              }}
                            >
                              编辑引用
                            </Button>
                          </div>
                        )}
                      </div>
                      {(() => {
                        const rawTargetId =
                          ref.assetId ??
                          ref.snippetId ??
                          ref.documentId ??
                          ref.apiDefinitionId ??
                          ref.resourceId ??
                          ref.id ??
                          "";
                        const resolvedTitle = ref.assetId
                          ? refTargetNames[`asset:${ref.assetId}`]
                          : ref.snippetId
                            ? refTargetNames[`snippet:${ref.snippetId}`]
                            : ref.documentId
                              ? refTargetNames[`doc:${ref.documentId}`]
                              : ref.apiDefinitionId
                                ? `${refTargetNames[`api:${ref.apiDefinitionId}`] ?? formatTruncatedId(ref.apiDefinitionId)} / ${ref.operationId ?? ""}`
                                : ref.provider
                                  ? `${ref.provider}: ${ref.resourceId ?? ref.id}`
                                  : undefined;
                        return (
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-medium text-foreground">
                              {resolvedTitle ?? formatTruncatedId(rawTargetId)}
                            </span>
                            {rawTargetId && (
                              <CopyableId
                                value={rawTargetId}
                                label="引用目标 ID"
                                truncate={{ head: 6, tail: 4 }}
                              />
                            )}
                          </div>
                        );
                      })()}
                      {ref.type === "image" && (
                        <div className="text-[11px] text-muted-foreground">
                          AltText:{" "}
                          {ref.altText === undefined
                            ? "继承素材默认 (未覆写)"
                            : ref.altText === ""
                              ? "显式留空 (装饰图片)"
                              : `覆写: "${ref.altText}"`}
                        </div>
                      )}
                      {ref.type === "snippetRef" && (
                        <div className="text-[11px] text-muted-foreground space-y-1">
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
                                <div className="text-success-surface-foreground">
                                  已是最新已批准修订
                                </div>
                              );
                            return (
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="px-1 py-0.5 rounded bg-warning-surface text-warning-surface-foreground border border-warning-border font-medium">
                                  #{pinned} 待升级（可用 #{latest}）
                                </span>
                                {s.writable && (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    type="button"
                                    disabled={s.busy}
                                    data-testid={`snippet-upgrade-${ref.id ?? ""}`}
                                    className="text-[11px] text-primary hover:underline disabled:opacity-40"
                                    onClick={() =>
                                      updateSnippetRefRevision(ref.id, latest)
                                    }
                                  >
                                    显式升级到 #{latest}
                                  </Button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <div className="text-[11px] text-muted-foreground leading-tight">
              Snippet 固定精确已批准修订；显式升级只改消费者草稿并重新提审。
            </div>
            <div className="pt-2 border-t border-border">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={() => void historyOpen()}
              >
                查看不可变修订历史 →
              </Button>
            </div>
          </div>
        </EditorProperties>
      </div>
      {modal === "submit" && (
        <ModalDialog
          label="提交精确修订审核"
          title="提交精确修订审核"
          layout="panel"
          size="md"
          onClose={() => setModal(null)}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                onClick={() => {
                  setModal(null);
                  void run(async () => {
                    await s.submit();
                    onDocumentMutated?.();
                  });
                }}
              >
                确认提交审核
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            确认后保存当前草稿，创建不可变修订，并以该精确修订作为审核目标。批准后由站点单独发布。
          </p>
          {reviewIntent && (
            <Alert variant="warning">
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription data-testid="governance-review-intent">
                本次复核发起自内容治理清单：确认后会保存当前草稿、冻结精确修订并提交审核；不创建工单，也不会自动下线或改变当前线上
                Publication。
              </AlertDescription>
            </Alert>
          )}
          <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm font-semibold text-foreground">
            {s.draft.title} · {d.locale}
          </div>
        </ModalDialog>
      )}
      {modal === "archive" && (
        <ModalDialog
          label="归档当前语言文档"
          title="归档当前语言文档"
          layout="panel"
          size="md"
          onClose={() => setModal(null)}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  setModal(null);
                  void run(async () => {
                    await s.archive();
                    onDocumentMutated?.();
                  });
                }}
              >
                确认归档
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            归档 {d.locale}{" "}
            后冻结编辑与提审，历史修订保留。文档在空间树中的节点结构保持不变。
          </p>
        </ModalDialog>
      )}
      {modal === "history" && (
        <ModalDialog
          label="修订历史"
          title="修订历史"
          layout="panel"
          size="2xl"
          onClose={() => setModal(null)}
          footer={
            <Button
              type="button"
              variant="outline"
              onClick={() => setModal(null)}
            >
              关闭
            </Button>
          }
        >
          {historyError ? (
            <AsyncState
              variant="compact"
              error={{ message: historyError, err: null }}
              title="历史读取失败"
              primaryAction={{
                label: "重试",
                onClick: () => void historyOpen(),
              }}
            />
          ) : revisions.length ? (
            revisions.map((r) => {
              const isApprovedRev = s.approvedRevision === r.revision;
              const isReviewRev = s.reviewRevision === r.revision;
              return (
                <div
                  key={r.revision}
                  className="rounded-lg border border-border bg-card p-3 text-sm flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                      <span>修订 #{r.revision}</span>
                      <span className="truncate font-medium">{r.title}</span>
                      {isApprovedRev && (
                        <StatusBadge tone="success">当前批准指针</StatusBadge>
                      )}
                      {isReviewRev && (
                        <StatusBadge tone="warning" dot>
                          待审目标
                        </StatusBadge>
                      )}
                    </div>
                    <p
                      className="text-xs text-muted-foreground font-mono truncate"
                      title={r.sourceWorkingCopyVersion}
                    >
                      来源草稿: {r.sourceWorkingCopyVersion}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <Button
                      variant="secondary"
                      size="xs"
                      type="button"
                      onClick={() => {
                        setSelectedReviewRev(r.revision);
                        // Explicit diff: the 审阅差异 entry always opens the
                        // diff view, even right after a 查看全文 click.
                        setSelectedReviewView("diff");
                        setModal(null);
                        setViewMode("review");
                      }}
                    >
                      审阅差异
                    </Button>
                    {/* P2-T022: direct entry to this exact revision's read-only
                          full text (same wiring as 审阅差异, initial view full). */}
                    <Button
                      variant="outline"
                      size="xs"
                      type="button"
                      onClick={() => {
                        setSelectedReviewRev(r.revision);
                        setSelectedReviewView("full");
                        setModal(null);
                        setViewMode("review");
                      }}
                    >
                      查看全文
                    </Button>
                  </div>
                </div>
              );
            })
          ) : (
            <AsyncState
              state="empty"
              variant="compact"
              title="暂无不可变修订"
              description="暂无加载的不可变修订。保存草稿不会生成修订。"
            />
          )}
        </ModalDialog>
      )}
      {modal === "compare" && (
        <DraftComparison
          session={s}
          status={comparison}
          onClose={() => setModal(null)}
          onDiscard={discard}
          onSave={() => setReplaceServerConfirmOpen(true)}
        />
      )}
      {modal === "add_variant" && (
        <AddLocaleVariantModal
          document={s.snapshot.document}
          currentLocale={d.locale}
          editorService={s.service}
          onClose={() => setModal(null)}
          onCreated={(newLocale) => {
            setModal(null);
            onDocumentMutated?.();
            onSwitchLocale?.(newLocale);
          }}
        />
      )}
      {modal === "duplicate" && (
        <DuplicateDocumentModal
          projectId={s.snapshot.document.projectId}
          documentId={s.snapshot.document.documentId}
          sourceTitle={s.draft.title || d.locale}
          sourceSpaceId={s.snapshot.document.spaceId}
          sourceParentNodeId={s.snapshot.document.parentNodeId}
          currentLocale={d.locale}
          variantLocales={s.snapshot.document.variants.map((v) => v.locale)}
          editorService={s.service}
          spaceService={spaceService}
          writableSpaces={writableSpaces}
          onClose={() => setModal(null)}
          onDuplicated={(created) => {
            setModal(null);
            onDocumentMutated?.();
            if (onDuplicated) {
              onDuplicated(created);
              return;
            }
            const nextLocale =
              created.variants.find((v) => v.locale === d.locale)?.locale ??
              created.variants[0]?.locale ??
              d.locale;
            window.location.hash = buildSpaceDocHash({
              projectId: created.projectId,
              spaceId: created.spaceId,
              documentId: created.documentId,
              locale: nextLocale,
              demo: s.service.demo ? "editor" : false,
            });
          }}
        />
      )}
      {modal === "version_picker" &&
        (() => {
          const available = (s.snapshot.availableVersions ?? []).filter(
            (v) => !s.draft.applicableProductVersionIds.includes(v.versionId),
          );
          return (
            <ModalDialog
              label="添加适用产品版本"
              title="添加适用产品版本"
              description="选择此文档适用的产品版本。修改适用版本随当前草稿保存。"
              layout="panel"
              size="md"
              onClose={() => setModal(null)}
              footer={
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => setModal(null)}
                >
                  取消
                </Button>
              }
            >
              {available.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border bg-muted/30 px-4 py-6 text-center text-[13px] text-muted-foreground">
                  所有项目版本均已添加或暂无可用版本。
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {available.map((v) => (
                    <div
                      key={v.versionId}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5 transition-colors hover:bg-muted/50"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-foreground">
                          {v.key}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {v.name} ({v.status})
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="default"
                        size="xs"
                        className="shrink-0"
                        onClick={() => {
                          s.addApplicableProductVersion(v.versionId);
                          refresh();
                          setModal(null);
                        }}
                      >
                        添加
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </ModalDialog>
          );
        })()}
      {modal === "edit_reference" &&
        selectedRef &&
        (() => {
          const title = `编辑引用 · ${
            selectedRef.type === "image"
              ? "图片 Asset"
              : selectedRef.type === "snippetRef"
                ? "复用片段"
                : selectedRef.type
          }`;
          return (
            <ModalDialog
              label={title}
              title={title}
              layout="panel"
              size="md"
              flushBody
              onClose={() => {
                setModal(null);
                setSelectedRef(null);
              }}
            >
              <EditReferenceForm
                key={
                  selectedRef.id ??
                  selectedRef.assetId ??
                  selectedRef.snippetId ??
                  "ref"
                }
                selectedRef={selectedRef}
                snippetApproved={snippetApproved}
                onReplaceAsset={() => {
                  setModal(null);
                  setAssetPickerMode("replace");
                }}
                onCancel={() => {
                  setModal(null);
                  setSelectedRef(null);
                }}
                onSubmitImage={(altText) => {
                  if (typeof selectedRef.id === "string") {
                    kdocRef.current?.replaceAsset(
                      selectedRef.id,
                      selectedRef.assetId ?? "",
                      altText,
                    );
                  }
                  setModal(null);
                  setSelectedRef(null);
                }}
                onSubmitSnippet={(revision) => {
                  kdocRef.current?.updateSnippetRevision(
                    selectedRef.id,
                    revision,
                  );
                  setModal(null);
                  setSelectedRef(null);
                }}
              />
            </ModalDialog>
          );
        })()}
      {inlineLinks.picker}
      {referencePicker && !disabled && (
        <DocumentReferencePicker
          service={s.service}
          projectId={projectId}
          locale={d.locale}
          source={s.snapshot.document}
          sourceSpaceName={s.snapshot.spaceName}
          currentDocument={{
            documentId: s.snapshot.document.documentId,
            title: s.draft.title,
            locale: d.locale,
            spaceName: s.snapshot.spaceName,
            body: latestValueRef.current,
          }}
          replacing={Boolean(referencePicker.referenceId)}
          onClose={() => setReferencePicker(null)}
          onPick={(documentId, blockId) => {
            // Block references always name an excerpt block; only inline links
            // accept the whole-document target and never reach this picker.
            if (!blockId) return;
            if (referencePicker.referenceId)
              kdocRef.current?.changeDocumentRef(referencePicker.referenceId, {
                documentId,
                blockId,
              });
            else kdocRef.current?.insertDocumentRef(documentId, blockId);
            setReferencePicker(null);
          }}
        />
      )}
      {referenceLocales && (
        <ModalDialog
          label="选择目标文档语言"
          title="选择目标文档语言"
          layout="panel"
          size="md"
          onClose={() => setReferenceLocales(null)}
          footer={
            <Button
              variant="outline"
              type="button"
              onClick={() => setReferenceLocales(null)}
            >
              取消
            </Button>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            目标缺少当前语言 {d.locale}。请选择要打开的版本。
          </p>
          <div className="flex flex-wrap gap-2">
            {referenceLocales.locales.map((locale) => (
              <Button
                variant="outline"
                size="sm"
                key={locale}
                type="button"
                onClick={() => {
                  setReferenceLocales(null);
                  void openReference(
                    referenceLocales.documentId,
                    undefined,
                    locale,
                  );
                }}
              >
                {locale}
              </Button>
            ))}
          </div>
        </ModalDialog>
      )}
      {assetPickerMode && (
        <AssetPickerModal
          projectId={s.snapshot.document.projectId}
          assetService={assetService}
          mode={assetPickerMode.includes("attachment") ? "attachment" : "image"}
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
          onClose={() => setAssetPickerMode(null)}
        />
      )}
      <ConfirmAction
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title="丢弃本地修改并重新加载？"
        description="确认丢弃本地未保存输入和所选恢复缓存？此操作不可撤销。建议先复制需要保留的内容。"
        confirmLabel="丢弃并重新加载"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={confirmDiscard}
      />
      <ConfirmAction
        open={replaceServerConfirmOpen}
        onOpenChange={setReplaceServerConfirmOpen}
        title="用本地内容替换服务器草稿？"
        description="已核对差异，确认使用本地完整内容替换所比较的服务器草稿？保存 WorkingCopy 不会生成修订（Revision）。"
        confirmLabel="确认替换服务器草稿"
        cancelLabel="取消"
        confirmVariant="default"
        onConfirm={() => {
          setReplaceServerConfirmOpen(false);
          void run(async () => {
            await s.saveCompared();
            setModal(null);
          });
        }}
      />
      <ConfirmAction
        open={pendingLeaveHash !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeaveHash(null);
        }}
        title="离开当前编辑页面？"
        description="草稿尚未保存或操作结果待确认，离开后未保存更改可能丢失。建议先保存或复制本地内容。"
        confirmLabel="确定离开"
        cancelLabel="留在当前页"
        confirmVariant="destructive"
        onConfirm={() => {
          const target = pendingLeaveHash;
          setPendingLeaveHash(null);
          if (target) {
            allowLeaveRef.current = true;
            window.location.hash = target;
          }
        }}
      />
    </div>
  );
}

function EditReferenceForm({
  selectedRef,
  snippetApproved,
  onReplaceAsset,
  onCancel,
  onSubmitImage,
  onSubmitSnippet,
}: {
  selectedRef: {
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
  };
  snippetApproved: Record<string, number[] | null>;
  onReplaceAsset: () => void;
  onCancel: () => void;
  onSubmitImage: (altText: string | undefined) => void;
  onSubmitSnippet: (revision: number) => void;
}) {
  const [altChoice, setAltChoice] = useState<"omit" | "empty" | "custom">(() =>
    selectedRef.altText === undefined
      ? "omit"
      : selectedRef.altText === ""
        ? "empty"
        : "custom",
  );
  const [altCustom, setAltCustom] = useState(selectedRef.altText ?? "");
  const approved = selectedRef.snippetId
    ? snippetApproved[selectedRef.snippetId]
    : undefined;
  const pinned = selectedRef.revision ?? 1;
  const [revisionValue, setRevisionValue] = useState<string>(() =>
    approved && approved.length > 0
      ? approved.includes(pinned)
        ? String(pinned)
        : "__unapproved"
      : String(pinned),
  );

  return (
    <form
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (selectedRef.type === "image") {
          const altText =
            altChoice === "omit"
              ? undefined
              : altChoice === "empty"
                ? ""
                : altCustom;
          onSubmitImage(altText);
        } else if (selectedRef.type === "snippetRef") {
          const parsed = parseInt(revisionValue, 10);
          const rev = Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
          onSubmitSnippet(rev);
        }
      }}
    >
      <DialogBody className="text-[13px]">
        <div className="font-mono text-xs p-2.5 bg-muted rounded-lg border border-border text-foreground">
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
              <label className="font-medium block text-foreground">
                AltText 语义
              </label>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={onReplaceAsset}
                className="text-xs text-primary hover:underline"
              >
                从素材库更换图片…
              </Button>
            </div>
            <RadioGroup
              value={altChoice}
              onValueChange={(value) =>
                setAltChoice(value as "omit" | "empty" | "custom")
              }
              className="gap-1.5"
            >
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="omit" id="edit-ref-alt-omit" />
                <span>继承素材默认值 (省略 altText)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="empty" id="edit-ref-alt-empty" />
                <span>显式空字符串 (装饰性图片，屏幕阅读器忽略)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="custom" id="edit-ref-alt-custom" />
                <span>当前上下文覆写</span>
              </label>
            </RadioGroup>
            <Input
              value={altCustom}
              onChange={(e) => setAltCustom(e.target.value)}
              placeholder="输入覆写的 AltText"
              className="mt-1"
            />
          </div>
        )}
        {selectedRef.type === "snippetRef" && (
          <div className="space-y-2">
            <label className="font-medium block text-foreground">
              固定已批准修订（仅允许精确已批准修订）
            </label>
            {approved && approved.length > 0 ? (
              <Select value={revisionValue} onValueChange={setRevisionValue}>
                <SelectTrigger
                  aria-label="固定已批准修订号"
                  className="w-full bg-surface text-[13px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!approved.includes(pinned) && (
                    <SelectItem value="__unapproved" disabled>
                      #{pinned} (未批准或不存在，须重新选择)
                    </SelectItem>
                  )}
                  {approved.map((rev) => (
                    <SelectItem key={rev} value={String(rev)}>
                      修订 #{rev}
                      {rev === Math.max(...approved) ? " (最新已批准)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                type="number"
                min="1"
                step="1"
                required
                value={revisionValue}
                onChange={(e) => setRevisionValue(e.target.value)}
                aria-label="固定已批准修订号"
              />
            )}
            <p className="text-xs text-muted-foreground">
              显式升级只改消费者草稿并重新提审，不改写源 Snippet；无 latest
              浮动引用。
            </p>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" variant="default">
          保存引用
        </Button>
      </DialogFooter>
    </form>
  );
}
