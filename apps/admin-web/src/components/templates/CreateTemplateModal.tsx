import { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Textarea,
} from "@docfabric/ui";
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { randomId } from "../../utils/randomId.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplate,
  DocumentTemplateCategoryItem,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import {
  buildTemplateCategoryOptions,
  templateScopeOptions,
  titlePatternPreview,
  type TemplateWriteContext,
} from "./templateModels.ts";

function emptyTemplateBody(): DocumentTemplate["body"] {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: `tpl-${randomId().slice(0, 8)}`,
        content: [],
      },
    ],
  };
}

export interface CreateTemplateModalProps {
  projectId: string;
  defaultLocale?: string;
  sourceTemplate?: DocumentTemplate;
  categories?: readonly DocumentTemplateCategoryItem[];
  writeContext: TemplateWriteContext;
  service?: DocumentTemplateService;
  onClose: () => void;
  onCreated: (result: { template: DocumentTemplate; etag: string }) => void;
  onOpenCategoryManager?: () => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function CreateTemplateModal({
  projectId,
  defaultLocale = "zh-CN",
  sourceTemplate,
  categories = [],
  writeContext,
  service: injectedService,
  onClose,
  onCreated,
  onOpenCategoryManager,
  fallbackFocusElement,
}: CreateTemplateModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const scopeOptions = useMemo(
    () => templateScopeOptions(writeContext),
    [writeContext],
  );
  const categoryOptions = useMemo(
    () => buildTemplateCategoryOptions(categories),
    [categories],
  );
  const initialScope =
    sourceTemplate?.spaceId &&
    scopeOptions.some((o) => o.value === sourceTemplate.spaceId)
      ? sourceTemplate.spaceId
      : (scopeOptions[0]?.value ?? "");
  const [name, setName] = useState(
    sourceTemplate ? `${sourceTemplate.name.slice(0, 116)}（副本）` : "",
  );
  const [description, setDescription] = useState(
    sourceTemplate?.description ?? "",
  );
  const [category, setCategory] = useState<string>(
    sourceTemplate?.category ?? "custom",
  );
  const [locale, setLocale] = useState(sourceTemplate?.locale ?? defaultLocale);
  const [defaultAudience, setDefaultAudience] = useState<
    DocumentTemplate["defaultAudience"]
  >(sourceTemplate?.defaultAudience ?? "Internal");
  const [titlePattern, setTitlePattern] = useState(
    sourceTemplate?.titlePattern ?? "",
  );
  const [scope, setScope] = useState(initialScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isClone = Boolean(sourceTemplate);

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
    setBusy(true);
    setError("");
    try {
      const body = sourceTemplate?.body
        ? structuredClone(sourceTemplate.body)
        : emptyTemplateBody();
      const created = await service.createTemplate(projectId, {
        name: trimmedName,
        description,
        category,
        locale: locale.trim(),
        defaultAudience,
        titlePattern,
        body,
        spaceId: scope || null,
      });
      onCreated({ template: created.value, etag: created.etag });
    } catch (err) {
      setError(err instanceof Error ? err.message : "模板创建失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      label={isClone ? "克隆为自定义模板" : "新建文档模板"}
      title={isClone ? "克隆为自定义模板" : "新建文档模板"}
      titleAction={
        <HelpTip
          side="bottom"
          content="先设置模板基础属性；创建后将自动进入独立模板编辑页编写 Block 结构化正文，不会创建文档、修订或发布。"
        />
      }
      layout="panel"
      size="lg"
      showCloseButton={!busy}
      fallbackFocusElement={fallbackFocusElement}
      onClose={close}
      footer={
        <>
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
            form="template-create-form"
            loading={busy}
            disabled={scopeOptions.length === 0}
            data-testid="template-create-submit"
          >
            创建并进入编辑器
          </Button>
        </>
      }
    >
      <form
        id="template-create-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="space-y-4"
        data-testid="template-create-form"
      >
        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs break-words">
              {error}
            </AlertDescription>
          </Alert>
        )}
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
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            id="template-category"
            label={
              <span className="inline-flex items-center gap-2">
                <span>分类</span>
                {onOpenCategoryManager && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-xs font-normal"
                    onClick={onOpenCategoryManager}
                  >
                    管理分类
                  </Button>
                )}
              </span>
            }
          >
            {() => (
              <SelectControl
                id="template-category"
                value={category}
                disabled={busy}
                onChange={setCategory}
                options={categoryOptions}
              />
            )}
          </FormField>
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
        </div>
        <FormField
          id="template-title-pattern"
          label="标题模式"
          description={
            titlePattern.trim()
              ? `示例预览：${titlePatternPreview(titlePattern, "文档标题")}`
              : "可使用 {title} 占位，例如：PRD — {title}。"
          }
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
      </form>
    </ModalDialog>
  );
}
