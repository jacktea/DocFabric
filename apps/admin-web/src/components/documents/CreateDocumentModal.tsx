import { useEffect, useRef, useState } from "react";
import type { SpaceItem, DocumentItem } from "../../types.ts";
import {
  defaultDocumentService,
  type CreateDocumentInput,
  type DocumentCreationContext,
  type DocumentService,
} from "../../services/documentService.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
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
  const requestClose = () => {
    if (submittingRef.current) return;
    if (
      (title ||
        editedLocale !== undefined ||
        editedAudience ||
        selectedColIds.length) &&
      !window.confirm("放弃尚未创建的文档？")
    )
      return;
    onClose();
  };
  const overlayRef = useDialogAccessibility({ onClose: requestClose });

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
      if (primaryColId === id) setPrimaryColId(next[0] ?? null);
    } else {
      setSelectedColIds([...selectedColIds, id]);
      if (!primaryColId) setPrimaryColId(id);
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
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-document-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
    >
      <form
        onSubmit={submit}
        className="console-panel flex w-full max-w-lg max-h-[90dvh] flex-col overflow-hidden shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--console-line)]">
          <h2 id="create-document-title" className="font-semibold">
            新建知识文档
          </h2>
          <button
            type="button"
            aria-label="关闭"
            className="console-button"
            onClick={requestClose}
            disabled={submitting}
          >
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="overflow-y-auto p-5 space-y-4">
          {error && (
            <p role="alert" className="text-sm text-rose-700">
              {error}
            </p>
          )}
          <div>
            <label
              htmlFor="doc-space-select"
              className="block text-xs font-medium mb-1"
            >
              所属知识空间
            </label>
            <UiSelect
              id="doc-space-select"
              value={spaceId}
              onChange={changeSpace}
              sizeVariant="md"
              disabled={submitting || spaces.length === 0}
              placeholder="暂无可创建文档的空间"
              options={spaces.map(({ id, name }) => ({
                value: id,
                label: name,
              }))}
            />
          </div>
          <div>
            <label
              htmlFor="doc-title-input"
              className="block text-xs font-medium mb-1"
            >
              文档标题
            </label>
            <input
              id="doc-title-input"
              ref={titleInput}
              autoFocus
              required
              className="console-input w-full text-sm"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={submitting}
            />
          </div>
          {spaceId && !current && (
            <p className="console-muted text-sm" role="status">
              正在读取空间默认值与集合…
            </p>
          )}
          {(current?.error || refreshNeeded) && (
            <div className="space-y-2">
              {current?.error && (
                <p role="alert" className="text-sm text-rose-700">
                  {current.error}
                </p>
              )}
              <button
                type="button"
                className="console-button"
                onClick={() => {
                  setLoad(undefined);
                  setRefreshNeeded(false);
                  setError("");
                  setRetry((previous) => previous + 1);
                }}
              >
                重试读取空间
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="doc-locale-select"
                className="block text-xs font-medium mb-1"
              >
                首选语言
              </label>
              <input
                id="doc-locale-select"
                className="console-input w-full text-sm"
                required
                pattern={localePattern}
                disabled={!context || submitting || refreshNeeded}
                value={locale}
                list="doc-locale-suggestions"
                onChange={(event) => setEditedLocale(event.target.value)}
              />
              <datalist id="doc-locale-suggestions">
                <option value="zh-CN" />
                <option value="en-US" />
              </datalist>
            </div>
            <div>
              <label
                htmlFor="doc-audience-select"
                className="block text-xs font-medium mb-1"
              >
                受众分类
              </label>
              <UiSelect
                id="doc-audience-select"
                sizeVariant="md"
                value={audience ?? ""}
                disabled={!context || submitting || refreshNeeded}
                onChange={(value) =>
                  setEditedAudience(value as CreateDocumentInput["audience"])
                }
                options={audienceOptions.map((option) => ({
                  ...option,
                  value: option.value.toLowerCase(),
                }))}
              />
            </div>
          </div>
          {context && (
            <fieldset className="space-y-2" disabled={submitting}>
              <legend className="text-xs font-medium mb-1">
                集合归属（可选）
              </legend>
              {context.collections.length === 0 ? (
                <p className="console-muted text-xs">
                  当前空间暂无集合，文档将位于空间根节点。
                </p>
              ) : (
                <div className="max-h-36 overflow-y-auto rounded-lg border border-[var(--console-line)] p-2">
                  {context.collections.map((item) => {
                    const checked = selectedColIds.includes(item.id);
                    const primary = primaryColId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 p-1"
                      >
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCollection(item.id)}
                          />
                          {item.name}
                        </label>
                        {checked && (
                          <button
                            type="button"
                            className="console-button text-xs"
                            aria-pressed={primary}
                            onClick={() => setPrimaryColId(item.id)}
                          >
                            {primary ? "主集合" : "设为主集合"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </fieldset>
          )}
        </div>
        <footer className="flex justify-end gap-2 px-5 py-3 border-t border-[var(--console-line)]">
          <button
            type="button"
            className="console-button"
            disabled={submitting}
            onClick={requestClose}
          >
            取消
          </button>
          <button
            type="submit"
            className="console-button console-button-primary"
            disabled={!context || submitting || refreshNeeded}
          >
            {submitting ? "创建中…" : "创建文档"}
          </button>
        </footer>
      </form>
    </div>
  );
}
