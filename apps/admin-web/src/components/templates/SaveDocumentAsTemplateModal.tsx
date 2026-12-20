import { useEffect, useMemo, useState } from "react";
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
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplate,
  DocumentTemplateCategory,
  DocumentTemplateCategoryItem,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";
import {
  buildTemplateCategoryOptions,
  templateScopeOptions,
} from "./templateModels.ts";

export interface SaveDocumentAsTemplateModalProps {
  projectId?: string;
  documentId: string;
  documentTitle: string;
  locales: readonly string[];
  defaultLocale: string;
  spaces?: readonly SpaceItem[];
  projectRole?: string;
  projectArchived?: boolean;
  service?: DocumentTemplateService;
  onClose: () => void;
  onSaved: (template: DocumentTemplate) => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function SaveDocumentAsTemplateModal({
  projectId,
  documentId,
  documentTitle,
  locales,
  defaultLocale,
  spaces = [],
  projectRole,
  projectArchived = false,
  service: injectedService,
  onClose,
  onSaved,
  fallbackFocusElement,
}: SaveDocumentAsTemplateModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const [categories, setCategories] = useState<DocumentTemplateCategoryItem[]>(
    [],
  );
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    void service
      .listCategories(projectId, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setCategories(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCategories([]);
      });
    return () => controller.abort();
  }, [projectId, service]);
  const categoryOptions = useMemo(
    () => buildTemplateCategoryOptions(categories),
    [categories],
  );
  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const locale of [defaultLocale, ...locales]) {
      if (locale?.trim()) seen.add(locale);
    }
    if (seen.size === 0) seen.add("zh-CN");
    return [...seen];
  }, [defaultLocale, locales]);
  const scopeOptions = useMemo(
    () =>
      templateScopeOptions({
        projectArchived,
        projectRole,
        spaces,
        demo: services.demo,
      }),
    [projectArchived, projectRole, spaces, services.demo],
  );
  const [name, setName] = useState(
    `${documentTitle.slice(0, 114) || "文档"}模板`,
  );
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<DocumentTemplateCategory>("custom");
  const [locale, setLocale] = useState(defaultLocale);
  const [scope, setScope] = useState(() => scopeOptions[0]?.value ?? "");
  const [defaultAudience, setDefaultAudience] =
    useState<DocumentTemplate["defaultAudience"]>("Internal");
  const [titlePattern, setTitlePattern] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!scopeOptions.some((option) => option.value === scope)) {
      setScope(scopeOptions[0]?.value ?? "");
    }
  }, [scopeOptions, scope]);

  const submit = async () => {
    if (busy || scopeOptions.length === 0) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入模板名称。");
      return;
    }
    if (!new RegExp(`^${localePattern}$`).test(locale.trim())) {
      setError("请选择有效的来源语言。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await service.saveDocumentAsTemplate(documentId, {
        name: trimmed,
        description,
        category,
        locale: locale.trim(),
        ...(scope ? { spaceId: scope } : { spaceId: null }),
        defaultAudience,
        titlePattern,
      });
      onSaved(result.value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "另存为模板失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      label="另存为文档模板"
      title="另存为文档模板"
      titleAction={
        <HelpTip
          side="bottom"
          content="将当前文档的选定语言草稿保存为自定义模板；模板会剥离修订历史、审校决策、批注与权限，并生成新的块标识。"
        />
      }
      layout="panel"
      size="lg"
      showCloseButton={!busy}
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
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
            form="save-template-form"
            loading={busy}
            disabled={scopeOptions.length === 0}
            data-testid="save-template-submit"
          >
            保存为模板
          </Button>
        </>
      }
    >
      <form
        id="save-template-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="space-y-4"
        data-testid="save-template-form"
      >
        {scopeOptions.length === 0 && (
          <Alert variant="warning" role="status">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="text-xs">
              {projectArchived
                ? "当前项目已归档，无法保存为模板。"
                : "当前账号没有可写入的模板作用域（需要项目或活跃知识空间编辑权限）。"}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs break-words">
              {error}
            </AlertDescription>
          </Alert>
        )}
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
          来源文档：
          <span className="text-foreground">{documentTitle || documentId}</span>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="save-template-name" label="模板名称" required>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={120}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </FormField>
          <FormField id="save-template-category" label="分类">
            {() => (
              <SelectControl
                id="save-template-category"
                value={category}
                disabled={busy}
                onChange={(value) =>
                  setCategory(value as DocumentTemplateCategory)
                }
                options={categoryOptions}
              />
            )}
          </FormField>
          <FormField id="save-template-locale" label="来源语言" required>
            {() => (
              <SelectControl
                id="save-template-locale"
                value={locale}
                disabled={busy}
                onChange={setLocale}
                options={localeOptions.map((item) => ({
                  value: item,
                  label: item,
                }))}
              />
            )}
          </FormField>
          <FormField id="save-template-scope" label="模板作用域">
            {() => (
              <SelectControl
                id="save-template-scope"
                value={scope}
                disabled={busy || scopeOptions.length === 0}
                onChange={setScope}
                options={scopeOptions}
                placeholder="选择模板作用域"
              />
            )}
          </FormField>
          <FormField id="save-template-audience" label="默认受众">
            {() => (
              <SelectControl
                id="save-template-audience"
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
          <FormField id="save-template-title-pattern" label="标题模式">
            {(control) => (
              <Input
                {...control}
                value={titlePattern}
                maxLength={200}
                disabled={busy}
                onChange={(event) => setTitlePattern(event.target.value)}
                placeholder="例如：SOP — {title}"
              />
            )}
          </FormField>
        </div>
        <FormField id="save-template-description" label="模板说明">
          {(control) => (
            <Textarea
              {...control}
              value={description}
              maxLength={500}
              rows={2}
              disabled={busy}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </FormField>
        <p className="text-xs text-muted-foreground">
          当前操作只读取所选语言的草稿并创建模板，不会创建文档、修订、审阅或发布；跨文档引用不可达时会降级为纯文本并给出提示。
        </p>
      </form>
    </ModalDialog>
  );
}
