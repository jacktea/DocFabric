import {
  contentSlugHint,
  contentSlugPattern,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import { useEffect, useRef, useState } from "react";
import type { SpaceItem, DocumentItem } from "../../types.ts";
import {
  defaultDocumentService,
  type CreateDocumentInput,
  type DocumentCreationContext,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { ConfirmAction, FormActions, FormField } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";

interface CreateDocumentModalProps {
  projectId: string;
  spaces: SpaceItem[];
  onClose: () => void;
  onSuccess: (newDoc: DocumentItem) => void;
  service?: DocumentService;
}

export function CreateDocumentModal({
  projectId,
  spaces,
  onClose,
  onSuccess,
  service = defaultDocumentService,
}: CreateDocumentModalProps) {
  const [chosenSpace, setChosenSpace] = useState("");
  const [selectedColIds, setSelectedColIds] = useState<string[]>([]);
  const [primaryColId, setPrimaryColId] = useState<string | null>(null);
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

  const spaceId = chosenSpace || spaces[0]?.id || "";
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
    selectedColIds.length > 0;
  const requestClose = () => {
    if (submittingRef.current) return;
    if (dirty) setDiscardOpen(true);
    else onClose();
  };
  const dialogFocus = useDialogFocus(titleInput);

  useEffect(() => {
    if (!spaceId) return;
    const controller = new AbortController();
    void service
      .getCreationContext(projectId, spaceId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setLoad({ id: spaceId, context: result });
          setSelectedColIds((ids) =>
            ids.filter((id) =>
              result.collections.some((collection) => collection.id === id),
            ),
          );
          setPrimaryColId((id) =>
            result.collections.some((collection) => collection.id === id)
              ? id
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
    setSelectedColIds([]);
    setPrimaryColId(null);
    setError("");
    setRefreshNeeded(false);
  };

  const toggleCollection = (id: string) => {
    if (selectedColIds.includes(id)) {
      const next = selectedColIds.filter((item) => item !== id);
      setSelectedColIds(next);
      if (primaryColId === id) setPrimaryColId(null);
    } else {
      setSelectedColIds([...selectedColIds, id]);
      if (selectedColIds.length === 0) setPrimaryColId(id);
    }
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
      collectionIds: selectedColIds,
      primaryCollectionId: primaryColId,
    };
    const body = JSON.stringify(input);
    if (lastRequest.current?.body !== body)
      lastRequest.current = { body, key: crypto.randomUUID() };
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const created = await service.createDocument(
        input,
        lastRequest.current.key,
      );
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
          <DialogTitle>新建知识文档</DialogTitle>
          <DialogDescription>选择所属空间和初始属性。</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody>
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
                  disabled={submitting || spaces.length === 0}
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
                正在读取空间默认值与集合…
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
              <fieldset className="space-y-2" disabled={submitting}>
                <legend className="text-[13px] font-medium">
                  集合归属（可选）
                </legend>
                {!context.collections.length ? (
                  <p className="text-xs text-muted-foreground">
                    当前空间暂无集合，文档将位于空间根节点。
                  </p>
                ) : (
                  <div
                    className="max-h-36 overflow-y-auto rounded-lg border p-2"
                    tabIndex={0}
                    role="region"
                    aria-label="可选集合"
                  >
                    {context.collections.map((item) => {
                      const checked = selectedColIds.includes(item.id);
                      const primary = primaryColId === item.id;
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 p-1"
                        >
                          <label className="flex items-center gap-2 text-[13px]">
                            <Checkbox
                              checked={checked}
                              disabled={submitting}
                              onCheckedChange={() => toggleCollection(item.id)}
                            />
                            {item.name}
                          </label>
                          {checked && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-pressed={primary}
                              onClick={() =>
                                setPrimaryColId(primary ? null : item.id)
                              }
                            >
                              {primary ? "取消主集合" : "设为主集合"}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </fieldset>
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
