import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Combobox,
  ConsoleIcon,
  Input,
} from "@docfabric/ui";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AsyncState } from "../patterns/AsyncState.tsx";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import {
  buildParentOptions,
  ROOT_PARENT_VALUE,
} from "../documents/parentNodeOptions.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  adaptCoreDocumentToItem,
  type DocumentCreationContext,
  type DocumentService,
} from "../../services/documentService.ts";
import type {
  DocumentTemplateService,
  DocumentTemplateSummary,
} from "../../services/documentTemplateService.ts";
import type { DocumentItem, SpaceItem } from "../../types.ts";
import { randomId } from "../../utils/randomId.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  TEMPLATE_CATEGORY_LABELS,
  TEMPLATE_SOURCE_LABELS,
  templateScopeLabel,
  titlePatternPreview,
} from "./templateModels.ts";

export interface CreateDocumentFromTemplateModalProps {
  projectId: string;
  spaces: readonly SpaceItem[];
  defaultSpaceId?: string;
  lockSpace?: boolean;
  defaultParentNodeId?: string | null;
  defaultTemplateId?: string;
  service?: DocumentTemplateService;
  documentService?: DocumentService;
  onClose: () => void;
  onSuccess: (created: DocumentItem) => void;
  onBackToBlank?: () => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function CreateDocumentFromTemplateModal({
  projectId,
  spaces,
  defaultSpaceId,
  lockSpace = false,
  defaultParentNodeId = null,
  defaultTemplateId,
  service: injectedService,
  documentService: injectedDocumentService,
  onClose,
  onSuccess,
  onBackToBlank,
  fallbackFocusElement,
}: CreateDocumentFromTemplateModalProps) {
  const services = useConsoleServices();
  const templateService = injectedService ?? services.documentTemplate;
  const documentService = injectedDocumentService ?? services.document;
  const [templatesState, setTemplatesState] = useState<{
    loading: boolean;
    error?: string;
    items: DocumentTemplateSummary[];
  }>({ loading: true, items: [] });
  const [templateAttempt, setTemplateAttempt] = useState(0);
  const [templateId, setTemplateId] = useState(defaultTemplateId ?? "");
  const [chosenSpace, setChosenSpace] = useState(
    defaultSpaceId ?? spaces[0]?.id ?? "",
  );
  const spaceId = lockSpace
    ? (defaultSpaceId ?? spaces[0]?.id ?? "")
    : chosenSpace;
  const [contextState, setContextState] = useState<{
    loading: boolean;
    context?: DocumentCreationContext;
    error?: string;
  }>({ loading: false });
  const [parentNodeId, setParentNodeId] = useState<string | null>(
    defaultParentNodeId,
  );
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [locale, setLocale] = useState("");
  const [audience, setAudience] = useState("Internal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const lastRequest = useRef<{ body: string; key: string } | null>(null);
  const lastTemplateId = useRef<string>("");

  useEffect(() => {
    const controller = new AbortController();
    setTemplatesState({ loading: true, items: [] });
    void (async () => {
      try {
        const items: DocumentTemplateSummary[] = [];
        let cursor: string | undefined;
        const seen = new Set<string>();
        for (let pages = 0; pages < 50; pages += 1) {
          const page = await templateService.listTemplates(
            projectId,
            {
              includeBuiltins: true,
              scope: "all",
              limit: 100,
              cursor,
            },
            controller.signal,
          );
          items.push(...page.items);
          const next = page.nextCursor;
          if (!next || next === cursor || seen.has(next)) break;
          seen.add(next);
          cursor = next;
        }
        if (controller.signal.aborted) return;
        setTemplatesState({ loading: false, items });
        setTemplateId((current) => {
          if (current && items.some((t) => t.templateId === current)) {
            return current;
          }
          return defaultTemplateId &&
            items.some((t) => t.templateId === defaultTemplateId)
            ? defaultTemplateId
            : (items[0]?.templateId ?? "");
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        setTemplatesState({
          loading: false,
          items: [],
          error: err instanceof Error ? err.message : "无法读取文档模板列表。",
        });
      }
    })();
    return () => controller.abort();
  }, [projectId, templateService, templateAttempt, defaultTemplateId]);

  const selectedTemplate = useMemo(
    () =>
      templatesState.items.find((item) => item.templateId === templateId) ??
      null,
    [templatesState.items, templateId],
  );

  useEffect(() => {
    if (
      !selectedTemplate ||
      lastTemplateId.current === selectedTemplate.templateId
    ) {
      return;
    }
    lastTemplateId.current = selectedTemplate.templateId;
    setLocale(selectedTemplate.locale);
    setAudience(selectedTemplate.defaultAudience);
  }, [selectedTemplate]);

  useEffect(() => {
    if (!spaceId) {
      setContextState({ loading: false });
      return;
    }
    const controller = new AbortController();
    setContextState({ loading: true });
    documentService
      .getCreationContext(projectId, spaceId, controller.signal)
      .then((context) => {
        if (controller.signal.aborted) return;
        setContextState({ loading: false, context });
        setParentNodeId((prev) =>
          prev && context.treeNodes.some((node) => node.nodeId === prev)
            ? prev
            : defaultParentNodeId,
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setContextState({
          loading: false,
          error: err instanceof Error ? err.message : "无法读取空间目录结构。",
        });
      });
    return () => controller.abort();
  }, [projectId, spaceId, documentService, defaultParentNodeId]);

  const parentOptions = useMemo(
    () => buildParentOptions(contextState.context?.treeNodes ?? []),
    [contextState.context?.treeNodes],
  );

  const submit = async () => {
    if (submitting.current || busy) return;
    if (!selectedTemplate) {
      setError("请选择要使用的模板。");
      return;
    }
    if (!spaceId) {
      setError("请选择目标知识空间。");
      return;
    }
    if (!title.trim()) {
      setError("请输入文档标题。");
      return;
    }
    if (
      !locale.trim() ||
      !new RegExp(`^${localePattern}$`).test(locale.trim())
    ) {
      setError("请输入有效的语言代码，例如 zh-CN。");
      return;
    }
    const input = {
      targetSpaceId: spaceId,
      title: title.trim(),
      locale: locale.trim(),
      audience: audience as
        "Public" | "Customer" | "Partner" | "Internal" | "Private",
      ...(slug.trim() ? { slug: slug.trim() } : {}),
      parentNodeId,
    };
    const body = JSON.stringify({ templateId, input });
    if (lastRequest.current?.body !== body) {
      lastRequest.current = { body, key: randomId() };
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await templateService.createDocumentFromTemplate(
        projectId,
        selectedTemplate.templateId,
        input,
        lastRequest.current.key,
      );
      const adapted = adaptCoreDocumentToItem(
        result.document,
        spaces.map((space) => ({ spaceId: space.id, name: space.name })),
        locale.trim(),
      );
      notifyNavCountsChanged("documents");
      onSuccess(adapted);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "从模板创建文档失败，请重试。",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      label="从模板新建文档"
      title="从模板新建文档"
      description="选择内置、项目或空间模板创建草稿文档；新文档会生成全新的块标识，不会自动提审、批准或发布。"
      layout="panel"
      size="lg"
      showCloseButton={!busy}
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!submitting.current) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto"
        data-testid="create-from-template-form"
      >
        {onBackToBlank && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              data-testid="create-document-mode-blank"
              onClick={onBackToBlank}
            >
              新建空白文档
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={busy}
              data-testid="create-document-mode-template"
            >
              从模板新建
            </Button>
          </div>
        )}
        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs break-words">
              {error}
            </AlertDescription>
          </Alert>
        )}
        {templatesState.loading && (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在读取文档模板…"
          />
        )}
        {templatesState.error && (
          <AsyncState
            state="error"
            variant="compact"
            error={{ message: templatesState.error, err: templatesState }}
            primaryAction={{
              label: "重试读取模板",
              onClick: () => setTemplateAttempt((n) => n + 1),
            }}
          />
        )}
        {!templatesState.loading && !templatesState.error && (
          <>
            {templatesState.items.length === 0 ? (
              <Alert role="status">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs">
                  暂无可用模板。内置模板开箱即用；若列表为空请刷新重试。
                </AlertDescription>
              </Alert>
            ) : (
              <FormField
                id="from-template-select"
                label="选择模板"
                required
                description={
                  selectedTemplate
                    ? `${templateScopeLabel(selectedTemplate, spaces)} · ${TEMPLATE_CATEGORY_LABELS[selectedTemplate.category]}`
                    : undefined
                }
              >
                {() => (
                  <div data-testid="from-template-picker">
                    <Combobox
                      id="from-template-select"
                      options={templatesState.items.map((item) => ({
                        value: item.templateId,
                        label: item.name,
                        description: `${TEMPLATE_SOURCE_LABELS[item.source]} · ${TEMPLATE_CATEGORY_LABELS[item.category]} · ${item.locale} · ${item.defaultAudience}`,
                        keywords: [
                          item.description,
                          item.templateId,
                          item.locale,
                        ],
                      }))}
                      value={templateId}
                      onValueChange={setTemplateId}
                      placeholder="选择模板…"
                      searchPlaceholder="搜索模板名称或说明…"
                      disabled={busy}
                      aria-label="选择文档模板"
                    />
                  </div>
                )}
              </FormField>
            )}
            {selectedTemplate && (
              <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                <p className="text-foreground">
                  {selectedTemplate.description || "暂无模板说明"}
                </p>
                {selectedTemplate.titlePattern && (
                  <p>
                    标题模式：{selectedTemplate.titlePattern}（例如「
                    {titlePatternPreview(
                      selectedTemplate.titlePattern,
                      "示例标题",
                    )}
                    」）
                  </p>
                )}
                <p>
                  默认语言 {selectedTemplate.locale} · 默认受众{" "}
                  {selectedTemplate.defaultAudience}
                </p>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="from-template-space" label="所属知识空间" required>
                {() => (
                  <SelectControl
                    id="from-template-space"
                    value={spaceId}
                    disabled={busy || lockSpace || spaces.length === 0}
                    onChange={setChosenSpace}
                    options={spaces.map((space) => ({
                      value: space.id,
                      label: space.name,
                    }))}
                    placeholder="暂无可创建文档的空间"
                  />
                )}
              </FormField>
              <FormField id="from-template-parent" label="目录位置">
                {() => (
                  <SelectControl
                    id="from-template-parent"
                    value={parentNodeId ?? ROOT_PARENT_VALUE}
                    disabled={busy || contextState.loading}
                    onChange={(value) =>
                      setParentNodeId(
                        value === ROOT_PARENT_VALUE ? null : value,
                      )
                    }
                    options={[
                      { value: ROOT_PARENT_VALUE, label: "空间根目录" },
                      ...parentOptions.map((item) => ({
                        value: item.nodeId,
                        label: `${"　".repeat(Math.max(0, item.depth - 1))}${item.depth > 1 ? "└ " : ""}${item.kind === "folder" ? "[文件夹] " : "[文档] "}${item.label}`,
                      })),
                    ]}
                  />
                )}
              </FormField>
            </div>
            {contextState.loading && (
              <p role="status" className="text-xs text-muted-foreground">
                正在读取空间默认值与目录位置…
              </p>
            )}
            {contextState.error && (
              <Alert variant="warning" role="alert">
                <AlertDescription className="text-xs">
                  {contextState.error}
                </AlertDescription>
              </Alert>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="from-template-title" label="文档标题" required>
                {(control) => (
                  <Input
                    {...control}
                    required
                    value={title}
                    maxLength={200}
                    disabled={busy}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={
                      selectedTemplate?.titlePattern
                        ? titlePatternPreview(
                            selectedTemplate.titlePattern,
                            "文档标题",
                          )
                        : "请输入文档标题"
                    }
                  />
                )}
              </FormField>
              <FormField
                id="from-template-slug"
                label="文档 Slug（可选）"
                description="留空时根据标题自动生成；仅允许小写字母、数字与连字符。"
              >
                {(control) => (
                  <Input
                    {...control}
                    value={slug}
                    disabled={busy}
                    onChange={(event) => setSlug(event.target.value)}
                    placeholder="留空时根据标题生成"
                  />
                )}
              </FormField>
              <FormField id="from-template-locale" label="初始语言" required>
                {(control) => (
                  <Input
                    {...control}
                    value={locale}
                    disabled={busy}
                    onChange={(event) => setLocale(event.target.value)}
                    placeholder="zh-CN"
                  />
                )}
              </FormField>
              <FormField id="from-template-audience" label="初始受众" required>
                {() => (
                  <SelectControl
                    id="from-template-audience"
                    value={audience}
                    disabled={busy}
                    onChange={setAudience}
                    options={audienceOptions}
                  />
                )}
              </FormField>
            </div>
          </>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            loading={busy}
            disabled={!selectedTemplate || !spaceId}
            data-testid="create-from-template-submit"
          >
            创建草稿文档
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
