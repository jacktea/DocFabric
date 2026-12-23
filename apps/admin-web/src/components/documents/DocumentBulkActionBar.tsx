import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  DatePicker,
  Label,
  toast,
} from "@docfabric/ui";
import {
  ConfirmAction,
  FormField,
  HelpTip,
  ModalDialog,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { MAX_FAQ_SOURCE_DOCUMENTS } from "../ai/faqDraftGenerationModel.ts";
import { filterKdocDocuments } from "../spaces/fileDocumentModel.ts";
import type { DocumentItem, SpaceItem } from "../../types.ts";
import type {
  BulkDocumentAction,
  BulkDocumentOperation,
  BulkDocumentOperationResult,
  DocumentService,
} from "../../services/documentService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { randomId } from "../../utils/randomId.ts";
import { audienceOptions } from "../spaces/SpaceMetadataFields.tsx";
import { flattenSpaceTreeOptions } from "../sites/siteSources.ts";
import {
  ProjectMemberPicker,
  ReviewerPicker,
} from "../members/ProjectMemberPicker.tsx";
import {
  projectMembersToReviewerCandidates,
  projectReviewerCandidates,
} from "../members/memberDirectoryModel.ts";
import { useProjectMembers } from "../members/useProjectMembers.ts";
import {
  BULK_ACTION_LABELS,
  buildAssignOwnerPayload,
  buildAudiencePayload,
  buildGovernanceDatesPayload,
  buildMoveToNodePayload,
  buildMoveToTrashPayload,
  buildSubmitReviewPayload,
  bulkActionSummary,
  collectBulkFailures,
  failedDocumentIds,
  moveTargetSpace,
  validateBulkSelection,
  type BulkAudienceDraft,
  type BulkFailure,
  type BulkGovernanceDatesDraft,
  type BulkSubmitReviewDraft,
} from "./bulkActionModel.ts";

interface BulkResultState {
  action: BulkDocumentAction;
  succeeded: number;
  failed: number;
  failures: BulkFailure[];
}

function errorMessageOf(error: unknown): string {
  if (error instanceof TypeError) {
    return "连接中断，请刷新确认结果后重试。";
  }
  if (error instanceof Error) return error.message;
  return "批量操作失败，请稍后重试。";
}

export function DocumentBulkActionBar({
  documents,
  defaultLocale,
  documentService: injectedDocumentService,
  onClearSelection,
  onSettled,
  supported,
  canGenerateFaq = false,
  onGenerateFaq,
}: {
  documents: DocumentItem[];
  spaces?: SpaceItem[];
  defaultLocale?: string | null;
  documentService?: DocumentService;
  onClearSelection: () => void;
  onSettled: (failedIds: string[]) => void;
  supported: boolean;
  canGenerateFaq?: boolean;
  onGenerateFaq?: (
    docs: DocumentItem[],
    triggerEl: HTMLButtonElement | null,
  ) => void;
}) {
  const services = useConsoleServices();
  const documentService = injectedDocumentService ?? services.document;
  const projectId = documents[0]?.projectId ?? "";
  const kdocDocuments = useMemo(
    () => filterKdocDocuments(documents),
    [documents],
  );
  const [dialog, setDialog] = useState<BulkDocumentAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [result, setResult] = useState<BulkResultState>();
  const submitting = useRef(false);
  const active = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const faqOpener = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const submitKeyRef = useRef<{ body: string; key: string } | null>(null);

  const [ownerUserId, setOwnerUserId] = useState("");
  const [clearOwner, setClearOwner] = useState(false);
  const [governance, setGovernance] = useState<BulkGovernanceDatesDraft>({
    reviewMode: "keep",
    reviewDate: "",
    expirationMode: "keep",
    expirationDate: "",
  });
  const [audienceDraft, setAudienceDraft] = useState<BulkAudienceDraft>({
    audience: "Internal",
    localeMode: "one",
    locale: "",
  });
  const [targetParentId, setTargetParentId] = useState<string | null>(null);
  const [moveTree, setMoveTree] = useState<{
    state: "idle" | "loading" | "ready" | "error";
    nodes: ReturnType<typeof flattenSpaceTreeOptions>;
    error?: string;
  }>({ state: "idle", nodes: [] });
  const [submitDraft, setSubmitDraft] = useState<BulkSubmitReviewDraft>({
    locale: "",
    reviewerUserId: "",
  });

  const ownerCheckboxId = useId();
  const moveSpace = useMemo(() => moveTargetSpace(documents), [documents]);
  const needsMembers = dialog === "assign_owner" || dialog === "submit_review";
  const membersResult = useProjectMembers(
    projectId,
    services.team,
    needsMembers && Boolean(projectId),
  );
  const reviewerCandidates = useMemo(
    () =>
      projectMembersToReviewerCandidates(
        projectReviewerCandidates(membersResult.members),
      ),
    [membersResult.members],
  );
  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    if (defaultLocale) seen.add(defaultLocale);
    for (const doc of documents) {
      for (const locale of doc.locales) seen.add(locale);
    }
    if (seen.size === 0) seen.add("zh-CN");
    return [...seen];
  }, [documents, defaultLocale]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (dialog !== "move_to_node" || !moveSpace.enabled) return;
    const controller = new AbortController();
    setMoveTree({ state: "loading", nodes: [] });
    services.space
      .getSpaceTree(moveSpace.spaceId, undefined, controller.signal)
      .then((tree) => {
        if (controller.signal.aborted) return;
        setMoveTree({
          state: "ready",
          nodes: flattenSpaceTreeOptions(tree.nodes),
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setMoveTree({
          state: "error",
          nodes: [],
          error:
            err instanceof Error ? err.message : "无法读取知识空间目录树。",
        });
      });
    return () => controller.abort();
  }, [dialog, moveSpace, services.space]);

  const openAction = (
    action: BulkDocumentAction,
    trigger: HTMLButtonElement | null,
  ) => {
    triggerRef.current = trigger;
    setDialogError("");
    setDialog(action);
    const fallbackLocale = defaultLocale ?? documents[0]?.locales[0] ?? "zh-CN";
    if (action === "assign_owner") {
      setOwnerUserId("");
      setClearOwner(false);
    } else if (action === "set_governance_dates") {
      setGovernance({
        reviewMode: "keep",
        reviewDate: "",
        expirationMode: "keep",
        expirationDate: "",
      });
    } else if (action === "set_audience") {
      setAudienceDraft({
        audience: "Internal",
        localeMode: "one",
        locale: fallbackLocale,
      });
    } else if (action === "move_to_node") {
      setTargetParentId(null);
    } else if (action === "submit_review") {
      setSubmitDraft({
        locale: fallbackLocale,
        reviewerUserId: "",
      });
    }
  };

  const finishBulk = (
    action: BulkDocumentAction,
    outcome: BulkDocumentOperationResult,
  ) => {
    if (!active.current) return;
    const failures = collectBulkFailures(outcome, documents);
    setResult({
      action: outcome.action ?? action,
      succeeded: outcome.succeeded,
      failed: outcome.failed,
      failures,
    });
    setDialog(null);
    onSettled(failedDocumentIds(outcome));
    notifyNavCountsChanged("documents");
    if (outcome.failed === 0) {
      toast.success(bulkActionSummary(outcome));
    } else {
      toast.warning(bulkActionSummary(outcome), {
        description: "失败项已保留勾选，可核对原因后修正重试。",
      });
    }
    if (!active.current) return;
    // Keep the result panel in view and move focus after the dialog unmounts.
    window.setTimeout(() => resultRef.current?.focus(), 0);
  };

  const runBulk = async (
    action: BulkDocumentAction,
    payload: BulkDocumentOperation,
    idempotencyKey?: string,
  ) => {
    if (submitting.current || !projectId) return;
    const selectionError = validateBulkSelection(payload.documentIds);
    if (selectionError) {
      setDialogError(selectionError);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setDialogError("");
    try {
      const outcome = await documentService.bulkOperateDocuments(
        projectId,
        payload,
        idempotencyKey,
      );
      if (!active.current) return;
      finishBulk(action, outcome);
    } catch (error) {
      if (!active.current) return;
      const message = errorMessageOf(error);
      setDialogError(message);
      // Top-level errors keep the confirmation open with the user's input.
      toast.error(message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const submitOwner = () => {
    if (submitting.current || documents.length === 0) return;
    if (!clearOwner && !ownerUserId) {
      setDialogError("请选择一位项目成员，或勾选清空负责人。");
      return;
    }
    const payload = buildAssignOwnerPayload(
      documents.map((doc) => doc.id),
      clearOwner ? null : ownerUserId,
    );
    void runBulk("assign_owner", payload);
  };

  const submitGovernance = () => {
    if (submitting.current || documents.length === 0) return;
    const built = buildGovernanceDatesPayload(
      documents.map((doc) => doc.id),
      governance,
    );
    if (!built.payload) {
      setDialogError(built.error ?? "请检查治理日期设置。");
      return;
    }
    void runBulk("set_governance_dates", built.payload);
  };

  const submitAudience = () => {
    if (submitting.current || documents.length === 0) return;
    const built = buildAudiencePayload(
      documents.map((doc) => doc.id),
      audienceDraft,
    );
    if (!built.payload) {
      setDialogError(built.error ?? "请检查受众设置。");
      return;
    }
    void runBulk("set_audience", built.payload);
  };

  const submitMove = () => {
    if (submitting.current || documents.length === 0) return;
    if (!moveSpace.enabled) {
      setDialogError(moveSpace.reason);
      return;
    }
    const payload = buildMoveToNodePayload(
      documents.map((doc) => doc.id),
      targetParentId,
    );
    void runBulk("move_to_node", payload);
  };

  const submitReview = () => {
    if (submitting.current || documents.length === 0) return;
    const built = buildSubmitReviewPayload(
      documents.map((doc) => doc.id),
      submitDraft,
    );
    if (!built.payload) {
      setDialogError(built.error ?? "请检查批量提审设置。");
      return;
    }
    const body = JSON.stringify(built.payload);
    if (submitKeyRef.current?.body !== body) {
      submitKeyRef.current = { body, key: randomId() };
    }
    void runBulk("submit_review", built.payload, submitKeyRef.current.key);
  };

  const submitTrash = () => {
    if (submitting.current || documents.length === 0) return undefined;
    const payload = buildMoveToTrashPayload(documents.map((doc) => doc.id));
    return runBulk("move_to_trash", payload);
  };

  const closeDialog = () => {
    if (busy) return;
    setDialogError("");
    setDialog(null);
  };

  const activeDialogTitle: Record<BulkDocumentAction, string> = {
    assign_owner: "更改文档负责人",
    set_governance_dates: "设置治理日期",
    set_audience: "更改文档受众",
    move_to_node: "移动文档目录",
    submit_review: "批量提交审核",
    move_to_trash: "移入回收站",
  };
  const dialogDescription =
    dialog === "assign_owner"
      ? `为已选中的 ${documents.length} 篇文档设置负责人，保留各自的治理日期。支持搜索全部项目成员（含团队派生成员）或清空负责人。`
      : dialog === "set_governance_dates"
        ? `逐篇更新已选中的 ${documents.length} 篇文档的复审日与过期日；每个日期可保持、更新或清空。`
        : dialog === "set_audience"
          ? "仅修改草稿受众，不会直接变更线上站点；选择「全部已有语言」时，若某篇文档任一语言已归档，该篇将整篇报错跳过。"
          : dialog === "move_to_node"
            ? `将已选中的 ${documents.length} 篇文档移动到同一知识空间内的目标目录。`
            : dialog === "submit_review"
              ? "将基于当前草稿生成新修订并提交审阅，不会自动批准或发布。"
              : "";

  return (
    <>
      {documents.length > 0 && (
        <div
          id="bulk-action-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2"
        >
          <p role="status" className="text-sm tabular-nums">
            已选定 {documents.length} 篇文档
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {canGenerateFaq && onGenerateFaq && kdocDocuments.length > 0 && (
              <Button
                ref={faqOpener}
                variant="default"
                size="sm"
                data-testid="bulk-ai-generate-faq-btn"
                disabled={
                  busy || kdocDocuments.length > MAX_FAQ_SOURCE_DOCUMENTS
                }
                title={
                  kdocDocuments.length > MAX_FAQ_SOURCE_DOCUMENTS
                    ? `单次最多选择 ${MAX_FAQ_SOURCE_DOCUMENTS} 篇文档`
                    : "基于所选在线文档正文 AI 生成 FAQ 草稿"
                }
                onClick={() => onGenerateFaq(kdocDocuments, faqOpener.current)}
              >
                <ConsoleIcon name="snippet" size={16} />
                AI 生成 FAQ
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!supported || busy}
              data-testid="bulk-assign-owner-btn"
              onClick={(event) =>
                openAction("assign_owner", event.currentTarget)
              }
            >
              <ConsoleIcon name="person" size={16} />
              更改负责人
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!supported || busy}
              data-testid="bulk-governance-dates-btn"
              onClick={(event) =>
                openAction("set_governance_dates", event.currentTarget)
              }
            >
              <ConsoleIcon name="calendar_today" size={16} />
              设置治理日期
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!supported || busy}
              data-testid="bulk-set-audience-btn"
              onClick={(event) =>
                openAction("set_audience", event.currentTarget)
              }
            >
              <ConsoleIcon name="flag" size={16} />
              更改受众
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!supported || busy || !moveSpace.enabled}
              title={
                moveSpace.enabled
                  ? "将所选文档移动到同一空间内的目录"
                  : moveSpace.reason
              }
              data-testid="bulk-move-to-node-btn"
              onClick={(event) =>
                openAction("move_to_node", event.currentTarget)
              }
            >
              <ConsoleIcon name="drive_file_move" size={16} />
              移动目录
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!supported || busy}
              data-testid="bulk-submit-review-btn"
              onClick={(event) =>
                openAction("submit_review", event.currentTarget)
              }
            >
              <ConsoleIcon name="fact_check" size={16} />
              批量提审
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={!supported || busy}
              data-testid="bulk-move-to-trash-btn"
              onClick={(event) =>
                openAction("move_to_trash", event.currentTarget)
              }
            >
              <ConsoleIcon name="delete" size={16} />
              移入回收站
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onClearSelection}
            >
              取消选择
            </Button>
          </div>
          {documents.length > 0 && !moveSpace.enabled && (
            <p
              data-testid="bulk-move-cross-space-hint"
              className="w-full text-xs text-muted-foreground"
            >
              {moveSpace.reason}
            </p>
          )}
          {canGenerateFaq && documents.length > MAX_FAQ_SOURCE_DOCUMENTS && (
            <p
              role="alert"
              data-testid="bulk-ai-faq-limit-hint"
              className="w-full text-xs text-warning-surface-foreground"
            >
              单次最多选择 {MAX_FAQ_SOURCE_DOCUMENTS} 篇文档（当前已选{" "}
              {documents.length} 篇），请取消多余勾选后再生成 FAQ。
            </p>
          )}
        </div>
      )}
      {result && (
        <div
          role="status"
          tabIndex={-1}
          ref={resultRef}
          data-testid="bulk-result-panel"
          className="space-y-2 border-b border-border px-4 py-3 text-sm"
        >
          <p>
            「{BULK_ACTION_LABELS[result.action] ?? result.action}」完成：成功{" "}
            {result.succeeded} 篇，失败 {result.failed} 篇。
          </p>
          {result.failures.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">
                以下失败项已保留勾选，可核对原因后修正重试：
              </p>
              <ul className="list-disc space-y-1 pl-5">
                {result.failures.map((failure) => (
                  <li
                    key={`${failure.documentId}-${failure.locale ?? ""}`}
                    className="[overflow-wrap:anywhere]"
                  >
                    {failure.title}
                    {failure.locale ? `（${failure.locale}）` : ""} ·{" "}
                    {failure.detail}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {dialog && dialog !== "move_to_trash" && (
        <ModalDialog
          label={activeDialogTitle[dialog]}
          title={activeDialogTitle[dialog]}
          titleAction={
            dialogDescription ? (
              <HelpTip side="bottom" content={dialogDescription} />
            ) : undefined
          }
          layout="panel"
          size="md"
          showCloseButton={!busy}
          fallbackFocusElement={triggerRef.current}
          onClose={closeDialog}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={closeDialog}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                loading={busy}
                data-testid={`bulk-confirm-${dialog}`}
                onClick={() => {
                  if (dialog === "assign_owner") submitOwner();
                  else if (dialog === "set_governance_dates")
                    submitGovernance();
                  else if (dialog === "set_audience") submitAudience();
                  else if (dialog === "move_to_node") submitMove();
                  else if (dialog === "submit_review") submitReview();
                }}
              >
                {dialog === "assign_owner"
                  ? "应用更改"
                  : dialog === "set_governance_dates"
                    ? "应用日期"
                    : dialog === "set_audience"
                      ? "应用受众"
                      : dialog === "move_to_node"
                        ? "移动文档"
                        : "确认提交审核"}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {dialogError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs">
                  {dialogError}
                </AlertDescription>
              </Alert>
            )}
            {dialog === "assign_owner" && (
              <>
                <FormField
                  id="document-bulk-owner"
                  label="项目成员"
                  required={!clearOwner}
                  description="来自项目有效成员名单，包含团队派生成员。"
                >
                  {() => (
                    <ProjectMemberPicker
                      id="document-bulk-owner"
                      members={membersResult.members}
                      value={ownerUserId}
                      onChange={setOwnerUserId}
                      state={membersResult.state}
                      error={membersResult.error}
                      allowClear
                      disabled={busy || clearOwner}
                      placeholder="搜索并选择项目成员…"
                      data-testid="bulk-owner-picker"
                    />
                  )}
                </FormField>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={ownerCheckboxId}
                    checked={clearOwner}
                    disabled={busy}
                    onCheckedChange={(checked) =>
                      setClearOwner(checked === true)
                    }
                  />
                  <Label htmlFor={ownerCheckboxId}>
                    清空负责人（设为未分配）
                  </Label>
                </div>
              </>
            )}
            {dialog === "set_governance_dates" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <FormField id="bulk-review-mode" label="复审日">
                    {() => (
                      <SelectControl
                        id="bulk-review-mode"
                        value={governance.reviewMode}
                        disabled={busy}
                        onChange={(value) =>
                          setGovernance((prev) => ({
                            ...prev,
                            reviewMode:
                              value as BulkGovernanceDatesDraft["reviewMode"],
                          }))
                        }
                        options={[
                          { value: "keep", label: "保持不变" },
                          { value: "set", label: "更新为" },
                          { value: "clear", label: "清空" },
                        ]}
                      />
                    )}
                  </FormField>
                  {governance.reviewMode === "set" && (
                    <div data-testid="bulk-review-date-picker">
                      <DatePicker
                        aria-label="复审日期"
                        value={governance.reviewDate}
                        disabled={busy}
                        onChange={(value) =>
                          setGovernance((prev) => ({
                            ...prev,
                            reviewDate: value,
                          }))
                        }
                      />
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <FormField id="bulk-expiration-mode" label="过期日">
                    {() => (
                      <SelectControl
                        id="bulk-expiration-mode"
                        value={governance.expirationMode}
                        disabled={busy}
                        onChange={(value) =>
                          setGovernance((prev) => ({
                            ...prev,
                            expirationMode:
                              value as BulkGovernanceDatesDraft["expirationMode"],
                          }))
                        }
                        options={[
                          { value: "keep", label: "保持不变" },
                          { value: "set", label: "更新为" },
                          { value: "clear", label: "清空" },
                        ]}
                      />
                    )}
                  </FormField>
                  {governance.expirationMode === "set" && (
                    <div data-testid="bulk-expiration-date-picker">
                      <DatePicker
                        aria-label="过期日期"
                        value={governance.expirationDate}
                        disabled={busy}
                        onChange={(value) =>
                          setGovernance((prev) => ({
                            ...prev,
                            expirationDate: value,
                          }))
                        }
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
            {dialog === "set_audience" && (
              <>
                <FormField id="bulk-audience-select" label="目标受众" required>
                  {() => (
                    <SelectControl
                      id="bulk-audience-select"
                      value={audienceDraft.audience}
                      disabled={busy}
                      onChange={(value) =>
                        setAudienceDraft((prev) => ({
                          ...prev,
                          audience: value,
                        }))
                      }
                      options={audienceOptions}
                    />
                  )}
                </FormField>
                <FormField id="bulk-audience-locale-mode" label="目标语言">
                  {() => (
                    <SelectControl
                      id="bulk-audience-locale-mode"
                      value={audienceDraft.localeMode}
                      disabled={busy}
                      onChange={(value) =>
                        setAudienceDraft((prev) => ({
                          ...prev,
                          localeMode: value as BulkAudienceDraft["localeMode"],
                        }))
                      }
                      options={[
                        { value: "one", label: "指定语言" },
                        { value: "all", label: "全部已有语言" },
                      ]}
                    />
                  )}
                </FormField>
                {audienceDraft.localeMode === "one" && (
                  <FormField id="bulk-audience-locale" label="语言" required>
                    {() => (
                      <SelectControl
                        id="bulk-audience-locale"
                        value={audienceDraft.locale}
                        disabled={busy}
                        onChange={(value) =>
                          setAudienceDraft((prev) => ({
                            ...prev,
                            locale: value,
                          }))
                        }
                        options={localeOptions.map((locale) => ({
                          value: locale,
                          label: locale,
                        }))}
                      />
                    )}
                  </FormField>
                )}
                <p className="text-xs text-muted-foreground">
                  仅修改草稿受众，不会直接变更线上站点；全部已有语言模式下，包含已归档语种的文档会整篇报错并跳过。
                </p>
              </>
            )}
            {dialog === "move_to_node" && (
              <>
                {!moveSpace.enabled ? (
                  <Alert variant="warning" role="alert">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription className="text-xs">
                      {moveSpace.reason}
                    </AlertDescription>
                  </Alert>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">
                      目标知识空间：{moveSpace.spaceName}
                      。仅可选择该空间内的文件夹、文档或根目录。
                    </p>
                    {moveTree.state === "loading" && (
                      <p
                        role="status"
                        className="text-xs text-muted-foreground"
                      >
                        正在读取目录结构…
                      </p>
                    )}
                    {moveTree.state === "error" && (
                      <Alert variant="destructive" role="alert">
                        <AlertDescription className="text-xs">
                          {moveTree.error}
                        </AlertDescription>
                      </Alert>
                    )}
                    {moveTree.state === "ready" && (
                      <FormField id="bulk-move-target" label="目标目录">
                        {() => (
                          <SelectControl
                            id="bulk-move-target"
                            value={targetParentId ?? ""}
                            disabled={busy}
                            onChange={(value) =>
                              setTargetParentId(value || null)
                            }
                            options={[
                              { value: "", label: "空间根目录" },
                              ...moveTree.nodes.map((node) => ({
                                value: node.id,
                                label: `${node.depth > 1 ? "　".repeat(Math.max(0, node.depth - 1)) : ""}${node.displayLabel}`,
                              })),
                            ]}
                          />
                        )}
                      </FormField>
                    )}
                  </>
                )}
              </>
            )}
            {dialog === "submit_review" && (
              <>
                <FormField id="bulk-submit-locale" label="提审语言" required>
                  {() => (
                    <SelectControl
                      id="bulk-submit-locale"
                      value={submitDraft.locale}
                      disabled={busy}
                      onChange={(value) =>
                        setSubmitDraft((prev) => ({
                          ...prev,
                          locale: value,
                        }))
                      }
                      options={localeOptions.map((locale) => ({
                        value: locale,
                        label: locale,
                      }))}
                    />
                  )}
                </FormField>
                <FormField
                  id="bulk-submit-reviewer"
                  label="指派审阅人（可选）"
                  description="使用项目级审阅员/管理员候选；若某篇为受限权限文档且目标审阅人无权，该篇将在结果明细中单篇报告 422 失败。"
                >
                  {() => (
                    <ReviewerPicker
                      id="bulk-submit-reviewer"
                      candidates={reviewerCandidates}
                      value={submitDraft.reviewerUserId}
                      onChange={(value) =>
                        setSubmitDraft((prev) => ({
                          ...prev,
                          reviewerUserId: value,
                        }))
                      }
                      loading={membersResult.state === "loading"}
                      error={
                        membersResult.state === "error"
                          ? membersResult.error
                          : undefined
                      }
                      disabled={busy}
                      data-testid="bulk-reviewer-picker"
                    />
                  )}
                </FormField>
                <Alert role="status">
                  <ConsoleIcon name="info" size={16} />
                  <AlertDescription className="text-xs">
                    确认后将基于当前草稿生成新修订并提交审阅，不会自动批准或发布。
                  </AlertDescription>
                </Alert>
              </>
            )}
          </div>
        </ModalDialog>
      )}

      <ConfirmAction
        open={dialog === "move_to_trash"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title="将所选文档移入回收站"
        description={`确认将已选中的 ${documents.length} 篇文档移入回收站？`}
        confirmLabel="确认移入回收站"
        confirmVariant="destructive"
        confirming={busy}
        onConfirm={submitTrash}
        onCloseAutoFocus={(event) => {
          const target = triggerRef.current ?? resultRef.current;
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
        details={
          <div className="space-y-1.5">
            {dialogError && (
              <p role="alert" className="text-destructive-surface-foreground">
                {dialogError}
              </p>
            )}
            <span>
              遇到被站点引用的文档会单篇跳过并报告原因，不会强制断开线上站点；失败项将保留勾选，可在核对后重试。
            </span>
          </div>
        }
      />
    </>
  );
}
