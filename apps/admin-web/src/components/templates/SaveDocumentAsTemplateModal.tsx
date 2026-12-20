import { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Textarea,
} from "@docfabric/ui";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplate,
  DocumentTemplateCategory,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";
import { TEMPLATE_CATEGORY_OPTIONS } from "./templateModels.ts";

export interface SaveDocumentAsTemplateModalProps {
  projectId: string;
  documentId: string;
  documentTitle: string;
  locales: readonly string[];
  defaultLocale: string;
  spaces?: readonly SpaceItem[];
  service?: DocumentTemplateService;
  onClose: () => void;
  onSaved: (template: DocumentTemplate) => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function SaveDocumentAsTemplateModal({
  documentId,
  documentTitle,
  locales,
  defaultLocale,
  spaces = [],
  service: injectedService,
  onClose,
  onSaved,
  fallbackFocusElement,
}: SaveDocumentAsTemplateModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const locale of [defaultLocale, ...locales]) {
      if (locale?.trim()) seen.add(locale);
    }
    if (seen.size === 0) seen.add("zh-CN");
    return [...seen];
  }, [defaultLocale, locales]);
  const spaceOptions = useMemo(
    () =>
      spaces.filter(
        (space) =>
          space.lifecycle === "active" &&
          (services.demo ||
            space.role === "administrator" ||
            space.role === "editor"),
      ),
    [spaces, services.demo],
  );
  const [name, setName] = useState(
    `${documentTitle.slice(0, 114) || "文档"}模板`,
  );
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<DocumentTemplateCategory>("custom");
  const [locale, setLocale] = useState(defaultLocale);
  const [scope, setScope] = useState("");
  const [defaultAudience, setDefaultAudience] =
    useState<DocumentTemplate["defaultAudience"]>("Internal");
  const [titlePattern, setTitlePattern] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (busy) return;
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
      description="将当前文档的选定语言草稿保存为自定义模板；模板会剥离修订历史、审校决策、批注与权限，并生成新的块标识。"
      layout="panel"
      size="lg"
      flushBody
      showCloseButton={!busy}
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="save-template-form"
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
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
            来源文档：
            <span className="text-foreground">
              {documentTitle || documentId}
            </span>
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
                  options={TEMPLATE_CATEGORY_OPTIONS}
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
                  disabled={busy}
                  onChange={setScope}
                  options={[
                    { value: "", label: "项目共享模板" },
                    ...spaceOptions.map((space) => ({
                      value: space.id,
                      label: `空间模板 · ${space.name}`,
                    })),
                  ]}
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
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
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
            data-testid="save-template-submit"
          >
            保存为模板
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
