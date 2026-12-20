import { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Textarea,
} from "@docfabric/ui";
import { KdocEditor } from "@docfabric/kdoc-editor";
import "@docfabric/kdoc-editor/styles.css";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { randomId } from "../../utils/randomId.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplate,
  DocumentTemplateCategory,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";
import {
  TEMPLATE_CATEGORY_OPTIONS,
  templateScopeOptions,
  type TemplateWriteContext,
} from "./templateModels.ts";

const TEMPLATE_BODY_INSERT_KINDS = [
  ["paragraph", "正文文本"],
  ["heading-1", "标题 1"],
  ["heading-2", "标题 2"],
  ["heading-3", "标题 3"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["taskList", "任务列表"],
  ["blockquote", "引用"],
  ["callout", "提示 Callout"],
  ["codeBlock", "代码块"],
  ["table", "表格"],
  ["steps", "步骤条 Steps"],
  ["tabs", "标签页 Tabs"],
  ["details", "折叠块 Details"],
  ["columns", "分栏布局"],
  ["horizontalRule", "分隔线"],
] as const;

function emptyTemplateBody(): DocumentTemplate["body"] {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: `tpl-${randomId().slice(0, 8)}`,
        content: [{ type: "text", text: "从这里开始编写模板正文…" }],
      },
    ],
  };
}

export interface TemplateEditModalProps {
  projectId: string;
  mode: "create" | "edit";
  template?: DocumentTemplate;
  etag?: string;
  spaces: readonly SpaceItem[];
  writeContext: TemplateWriteContext;
  service?: DocumentTemplateService;
  onClose: () => void;
  onSaved: (result: {
    template: DocumentTemplate;
    etag: string;
    created: boolean;
  }) => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function TemplateEditModal({
  projectId,
  mode,
  template,
  etag,
  spaces,
  writeContext,
  service: injectedService,
  onClose,
  onSaved,
  fallbackFocusElement,
}: TemplateEditModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const scopeOptions = useMemo(
    () => templateScopeOptions(writeContext),
    [writeContext],
  );
  const initialScope =
    mode === "edit"
      ? (template?.spaceId ?? "")
      : template?.spaceId &&
          scopeOptions.some((o) => o.value === template.spaceId)
        ? template.spaceId
        : (scopeOptions[0]?.value ?? "");
  const [name, setName] = useState(
    mode === "create" && template
      ? `${template.name.slice(0, 116)}（副本）`
      : (template?.name ?? ""),
  );
  const [description, setDescription] = useState(template?.description ?? "");
  const [category, setCategory] = useState<DocumentTemplateCategory>(
    template?.category ?? "custom",
  );
  const [locale, setLocale] = useState(template?.locale ?? "zh-CN");
  const [defaultAudience, setDefaultAudience] = useState<
    DocumentTemplate["defaultAudience"]
  >(template?.defaultAudience ?? "Internal");
  const [titlePattern, setTitlePattern] = useState(
    template?.titlePattern ?? "",
  );
  const [scope, setScope] = useState(initialScope);
  const [body, setBody] = useState<DocumentTemplate["body"]>(
    () =>
      (template?.body
        ? structuredClone(template.body)
        : emptyTemplateBody()) as DocumentTemplate["body"],
  );
  const [bodyError, setBodyError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readOnlyScope = mode === "edit";
  const scopeLabel =
    mode === "edit"
      ? template?.source === "space"
        ? `知识空间 · ${spaces.find((s) => s.id === template.spaceId)?.name ?? template?.spaceId}`
        : "项目共享"
      : "";

  const close = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请输入模板名称。");
      return;
    }
    if (!new RegExp(`^${localePattern}$`).test(locale.trim())) {
      setError("请输入有效的语言代码，例如 zh-CN 或 en-US。");
      return;
    }
    if (bodyError) {
      setError(bodyError);
      return;
    }
    if (mode === "edit" && (!template || !etag)) {
      setError("缺少模板版本信息，请重新加载后再保存。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const input = {
        name: trimmedName,
        description,
        category,
        locale: locale.trim(),
        defaultAudience,
        titlePattern,
        body,
      };
      if (mode === "edit" && template) {
        const updated = await service.updateTemplate(
          projectId,
          template.templateId,
          input,
          etag ?? "",
        );
        onSaved({
          template: updated.value,
          etag: updated.etag,
          created: false,
        });
      } else {
        const created = await service.createTemplate(projectId, {
          ...input,
          spaceId: scope || null,
        });
        onSaved({
          template: created.value,
          etag: created.etag,
          created: true,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "模板保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      label={mode === "edit" ? "编辑文档模板" : "新建文档模板"}
      title={mode === "edit" ? "编辑文档模板" : "新建文档模板"}
      description={
        mode === "edit"
          ? "更新模板元数据与结构化正文；已创建的文档不会受模板后续修改影响。"
          : "创建项目共享或知识空间专属模板。正文使用结构化内容块，不会创建文档、修订或发布。"
      }
      layout="panel"
      size="3xl"
      flushBody
      showCloseButton={!busy}
      fallbackFocusElement={fallbackFocusElement}
      onClose={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="template-edit-form"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="text-xs break-words">
                {error}
              </AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="template-name" label="模板名称" required>
              {(control) => (
                <Input
                  {...control}
                  value={name}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：发布检查清单"
                />
              )}
            </FormField>
            <FormField id="template-category" label="分类">
              {() => (
                <SelectControl
                  id="template-category"
                  value={category}
                  disabled={busy}
                  onChange={(value) =>
                    setCategory(value as DocumentTemplateCategory)
                  }
                  options={TEMPLATE_CATEGORY_OPTIONS}
                />
              )}
            </FormField>
          </div>
          <FormField id="template-description" label="模板说明">
            {(control) => (
              <Textarea
                {...control}
                value={description}
                maxLength={500}
                rows={2}
                disabled={busy}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="说明该模板适用场景与使用方式（最多 500 字）"
              />
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FormField id="template-locale" label="默认语言" required>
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
            <FormField id="template-audience" label="默认受众">
              {() => (
                <SelectControl
                  id="template-audience"
                  value={defaultAudience}
                  disabled={busy}
                  onChange={(value) =>
                    setDefaultAudience(
                      value as DocumentTemplate["defaultAudience"],
                    )
                  }
                  options={audienceOptions}
                />
              )}
            </FormField>
            <FormField
              id="template-title-pattern"
              label="标题模式"
              description="可使用 {title} 占位。"
            >
              {(control) => (
                <Input
                  {...control}
                  value={titlePattern}
                  maxLength={200}
                  disabled={busy}
                  onChange={(event) => setTitlePattern(event.target.value)}
                  placeholder="例如：PRD — {title}"
                />
              )}
            </FormField>
            {readOnlyScope ? (
              <FormField id="template-scope" label="作用域">
                {(control) => (
                  <Input {...control} value={scopeLabel} disabled readOnly />
                )}
              </FormField>
            ) : (
              <FormField id="template-scope" label="作用域" required>
                {() => (
                  <SelectControl
                    id="template-scope"
                    value={scope}
                    disabled={busy || scopeOptions.length === 0}
                    onChange={setScope}
                    options={scopeOptions}
                    placeholder="选择模板作用域"
                  />
                )}
              </FormField>
            )}
          </div>
          <FormField
            id="template-body"
            label="模板正文"
            required
            description="正文可使用基础结构块；包含图片、附件或复用内容引用的模板建议通过「另存为模板」或 .dfpkg 导入。"
            error={bodyError || undefined}
          >
            {() => (
              <div className="rounded-lg border border-border bg-surface p-2">
                <KdocEditor
                  value={body}
                  onKdocChange={(kdoc) => {
                    try {
                      setBody(kdoc as unknown as DocumentTemplate["body"]);
                      setBodyError("");
                    } catch {
                      setBodyError("模板正文结构校验失败，请调整内容。");
                    }
                  }}
                  editable={!busy}
                  mode="edit"
                  variant="classic"
                  preset="classic-standard"
                  chrome={{ toc: false }}
                  imageSourceMode="asset-only"
                  insertKinds={TEMPLATE_BODY_INSERT_KINDS}
                  ariaLabel="模板正文"
                  locale={locale}
                  className="min-h-64"
                />
              </div>
            )}
          </FormField>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            取消
          </Button>
          <Button
            type="submit"
            loading={busy}
            data-testid="template-edit-submit"
          >
            {mode === "edit" ? "保存模板" : "创建模板"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
