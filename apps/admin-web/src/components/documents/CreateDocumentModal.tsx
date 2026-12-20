import { randomId } from "../../utils/randomId.ts";
import {
  contentSlugHint,
  contentSlugPattern,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SpaceItem, DocumentItem } from "../../types.ts";
import type {
  CreateDocumentInput,
  DocumentCreationContext,
  DocumentService,
} from "../../services/documentService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import {
  ConfirmAction,
  DialogTitleWithHelp,
  FormActions,
  FormField,
} from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { buildParentOptions, ROOT_PARENT_VALUE } from "./parentNodeOptions.ts";
import { CreateDocumentFromTemplateModal } from "../templates/CreateDocumentFromTemplateModal.tsx";

interface CreateDocumentModalProps {
  projectId: string;
  spaces: SpaceItem[];
  defaultSpaceId?: string;
  lockSpace?: boolean;
  defaultParentNodeId?: string | null;
  initialMode?: "blank" | "template";
  onClose: () => void;
  onSuccess: (newDoc: DocumentItem) => void;
  service?: DocumentService;
}

export function CreateDocumentModal({
  projectId,
  spaces,
  defaultSpaceId,
  lockSpace = false,
  defaultParentNodeId = null,
  initialMode = "blank",
  onClose,
  onSuccess,
  service: injectedService,
}: CreateDocumentModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.document;
  const [templateMode, setTemplateMode] = useState(initialMode === "template");
  const [chosenSpace, setChosenSpace] = useState(defaultSpaceId ?? "");
  const [selectedParentNodeId, setSelectedParentNodeId] = useState<
    string | null
  >(defaultParentNodeId ?? null);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [editedLocale, setEditedLocale] = useState<string>();
  const [editedAudience, setEditedAudience] =
    useState<CreateDocumentInput["audience"]>();
  const [load, setLoad] = useState<{
    id: string;
    context?: DocumentCreationContext;
    error?: string;
  }>();
  const [retry, setRetry] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const submittingRef = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const lastRequest = useRef<{ body: string; key: string }>(null);

  const spaceId = chosenSpace || defaultSpaceId || spaces[0]?.id || "";
  const current = load?.id === spaceId ? load : undefined;
  const context = current?.context;
  const locale = editedLocale ?? context?.locale ?? "";
  const audience = editedAudience ?? context?.audience;
  const [discardOpen, setDiscardOpen] = useState(false);
  const dirty =
    title !== "" ||
    slug !== "" ||
    editedLocale !== undefined ||
    editedAudience !== undefined ||
    selectedParentNodeId !== (defaultParentNodeId ?? null);
  const requestClose = () => {
    if (submittingRef.current) return;
    if (dirty) setDiscardOpen(true);
    else onClose();
  };
  const dialogFocus = useDialogFocus(titleInput);

  const parentOptions = useMemo(
    () => buildParentOptions(context?.treeNodes ?? []),
    [context?.treeNodes],
  );

  useEffect(() => {
    if (!spaceId) return;
    const controller = new AbortController();
    void service
      .getCreationContext(projectId, spaceId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setLoad({ id: spaceId, context: result });
          setSelectedParentNodeId((prev) =>
            prev && result.treeNodes.some((node) => node.nodeId === prev)
              ? prev
              : null,
          );
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoad({
            id: spaceId,
            error:
              error instanceof TypeError
                ? "无法连接服务器。"
                : error instanceof Error
                  ? error.message
                  : "无法读取所选空间。",
          });
        }
      });
    return () => controller.abort();
  }, [spaceId, projectId, service, retry]);

  const changeSpace = (value: string) => {
    if (value === spaceId) return;
    setChosenSpace(value);
    setLoad(undefined);
    setSelectedParentNodeId(null);
    setError("");
    setRefreshNeeded(false);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !context ||
      !audience ||
      !locale ||
      submittingRef.current ||
      refreshNeeded
    )
      return;
    if (!title.trim()) {
      setError("请输入文档标题。");
      titleInput.current?.focus();
      return;
    }
    const input: CreateDocumentInput = {
      projectId,
      spaceId,
      title: title.trim(),
      slug: slug || undefined,
      locale,
      audience,
      parentNodeId: selectedParentNodeId,
    };
    const body = JSON.stringify(input);
    if (lastRequest.current?.body !== body)
      lastRequest.current = { body, key: randomId() };
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const created = await service.createDocument(
        input,
        lastRequest.current.key,
      );
      notifyNavCountsChanged("documents");
      onSuccess(created);
      onClose();
    } catch (error) {
      const status = (error as { status?: number }).status;
      setRefreshNeeded(status === 403 || status === 404 || status === 409);
      setError(
        error instanceof TypeError
          ? "无法连接服务器，请重试。"
          : error instanceof Error
            ? error.message
            : "创建文档失败，请重试。",
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (templateMode) {
    return (
      <CreateDocumentFromTemplateModal
        projectId={projectId}
        spaces={spaces}
        defaultSpaceId={defaultSpaceId}
        lockSpace={lockSpace}
        defaultParentNodeId={defaultParentNodeId}
        service={services.documentTemplate}
        documentService={service}
        onClose={onClose}
        onSuccess={onSuccess}
        onBackToBlank={() => setTemplateMode(false)}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        {...dialogFocus}
        layout="panel"
        size="lg"
        showCloseButton={!submitting}
        onInteractOutside={(event) => {
          if (dirty || submitting) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitleWithHelp help="选择所属空间、目录位置与初始语言受众。">
            新建知识文档
          </DialogTitleWithHelp>
        </DialogHeader>
        <form
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={submitting}
                data-testid="create-document-mode-blank"
              >
                新建空白文档
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                data-testid="create-document-mode-template"
                onClick={() => setTemplateMode(true)}
              >
                从模板新建
              </Button>
            </div>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <FormField id="doc-space-select" label="所属知识空间" required>
              {(control) => (
                <Select
                  value={spaceId}
                  onValueChange={changeSpace}
                  disabled={submitting || lockSpace || spaces.length === 0}
                >
                  <SelectTrigger {...control} className="w-full">
                    <SelectValue placeholder="暂无可创建文档的空间" />
                  </SelectTrigger>
                  <SelectContent>
                    {spaces.map(({ id, name }) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField id="doc-title-input" label="文档标题" required>
              {(control) => (
                <Input
                  {...control}
                  ref={titleInput}
                  required
                  value={title}
                  disabled={submitting}
                  onChange={(event) => setTitle(event.target.value)}
                />
              )}
            </FormField>
            <FormField
              id="doc-create-slug"
              label="文档 Slug（可选）"
              description={contentSlugHint}
            >
              {(control) => (
                <Input
                  {...control}
                  value={slug}
                  onChange={(event) => setSlug(event.target.value)}
                  pattern={contentSlugPattern}
                  maxLength={maxContentSlugLength}
                  placeholder="留空时根据标题生成"
                  disabled={submitting}
                />
              )}
            </FormField>
            {spaceId && !current && (
              <p className="text-[13px] text-muted-foreground" role="status">
                正在读取空间默认值与目录位置…
              </p>
            )}
            {(current?.error || refreshNeeded) && (
              <div className="space-y-2">
                {current?.error && (
                  <Alert variant="destructive">
                    <AlertDescription>{current.error}</AlertDescription>
                  </Alert>
                )}
                <Button
                  variant="outline"
                  onClick={() => {
                    setLoad(undefined);
                    setRefreshNeeded(false);
                    setError("");
                    setRetry((previous) => previous + 1);
                  }}
                >
                  重试读取空间
                </Button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="doc-locale-select" label="首选语言" required>
                {(control) => (
                  <Input
                    {...control}
                    required
                    pattern={localePattern}
                    disabled={!context || submitting || refreshNeeded}
                    value={locale}
                    list="doc-locale-suggestions"
                    onChange={(event) => setEditedLocale(event.target.value)}
                  />
                )}
              </FormField>
              <datalist id="doc-locale-suggestions">
                <option value="zh-CN" />
                <option value="en-US" />
              </datalist>
              <FormField id="doc-audience-select" label="受众分类" required>
                {(control) => (
                  <Select
                    value={audience ?? ""}
                    disabled={!context || submitting || refreshNeeded}
                    onValueChange={(value) =>
                      setEditedAudience(
                        value as CreateDocumentInput["audience"],
                      )
                    }
                  >
                    <SelectTrigger {...control} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {audienceOptions.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value.toLowerCase()}
                        >
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>
            {context && (
              <FormField
                id="doc-parent-node-select"
                label="目录位置"
                description="新文档将作为指定文件夹或父文档的子项；默认置于空间根目录。"
              >
                {(control) => (
                  <Select
                    value={selectedParentNodeId ?? ROOT_PARENT_VALUE}
                    onValueChange={(value) =>
                      setSelectedParentNodeId(
                        value === ROOT_PARENT_VALUE ? null : value,
                      )
                    }
                    disabled={submitting}
                  >
                    <SelectTrigger {...control} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ROOT_PARENT_VALUE}>
                        空间根目录
                      </SelectItem>
                      {parentOptions.map((item) => (
                        <SelectItem key={item.nodeId} value={item.nodeId}>
                          {"　".repeat(Math.max(0, item.depth - 1))}
                          {item.depth > 1 ? "└ " : ""}
                          {item.kind === "folder" ? "[文件夹] " : "[文档] "}
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            )}
          </DialogBody>
          <DialogFooter>
            <FormActions
              borderless
              className="w-full"
              saving={submitting}
              submitLabel="创建文档"
              submitDisabled={!context || refreshNeeded}
              cancelLabel="取消"
              onCancel={requestClose}
            />
          </DialogFooter>
        </form>
      </DialogContent>
      <ConfirmAction
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃尚未创建的文档？"
        description="关闭后将丢弃此次输入。"
        confirmLabel="放弃"
        onConfirm={onClose}
        onCloseAutoFocus={(event) => {
          if (titleInput.current?.isConnected) {
            event.preventDefault();
            titleInput.current.focus();
          }
        }}
      />
    </Dialog>
  );
}
