import { useId, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Input,
  Label,
  Textarea,
} from "@docfabric/ui";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ImportFileDropzone } from "../transfer/ImportFileDropzone.tsx";
import { audienceOptions } from "../spaces/SpaceMetadataFields.tsx";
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

export interface TemplateImportModalProps {
  projectId: string;
  spaces: readonly SpaceItem[];
  writeContext: TemplateWriteContext;
  service?: DocumentTemplateService;
  onClose: () => void;
  onImported: (result: { template: DocumentTemplate; etag: string }) => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function TemplateImportModal({
  projectId,
  spaces,
  writeContext,
  service: injectedService,
  onClose,
  onImported,
  fallbackFocusElement,
}: TemplateImportModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const scopeOptions = useMemo(
    () => templateScopeOptions(writeContext),
    [writeContext],
  );
  const [file, setFile] = useState<File | null>(null);
  const [locale, setLocale] = useState("");
  const [scope, setScope] = useState(scopeOptions[0]?.value ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<DocumentTemplateCategory>("custom");
  const [defaultAudience, setDefaultAudience] = useState("Internal");
  const [titlePattern, setTitlePattern] = useState("");
  const [inlineMissingSnippets, setInlineMissingSnippets] = useState(false);
  const [localError, setLocalError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inlineId = useId();

  const submit = async () => {
    if (busy) return;
    if (!file) {
      setLocalError("请选择 .dfpkg 原生包文件。");
      return;
    }
    if (!/\.dfpkg$/i.test(file.name)) {
      setLocalError("仅支持导入 .dfpkg 格式的 DocFabric 原生包。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await service.importTemplatePackage(projectId, {
        file,
        fileName: file.name,
        ...(locale.trim() ? { locale: locale.trim() } : {}),
        ...(scope ? { spaceId: scope } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
        description,
        category,
        defaultAudience,
        titlePattern,
        inlineMissingSnippets,
      });
      onImported({ template: result.value, etag: result.etag });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "模板导入失败，请检查文件后重试。",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      label="导入文档模板"
      title="导入文档模板（.dfpkg）"
      description="复用 DocFabric 原生包导入模板：保留结构化正文与资源引用，不创建文档、修订或发布。"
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
        data-testid="template-import-form"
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
          <ImportFileDropzone
            accept=".dfpkg,application/vnd.docfabric.package+zip"
            hint="选择从 DocFabric 导出的 .dfpkg（单篇文档包）作为模板；完整性与体积上限由服务端校验。"
            selectedFile={file}
            loading={busy}
            disabled={busy}
            error={localError || null}
            testIdPrefix="template-import"
            onSelectFile={(next) => {
              setFile(next);
              setLocalError("");
              setError("");
            }}
            onClearFile={() => {
              setFile(null);
              setLocalError("");
            }}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="template-import-locale"
              label="目标语言（多语种包必填）"
              description="单语种包可留空自动识别；包内含多个语种时必须显式填写其中一个，例如 zh-CN。"
            >
              {(control) => (
                <Input
                  {...control}
                  value={locale}
                  disabled={busy}
                  onChange={(event) => setLocale(event.target.value)}
                  placeholder="例如 zh-CN"
                />
              )}
            </FormField>
            <FormField id="template-import-scope" label="导入到" required>
              {() => (
                <SelectControl
                  id="template-import-scope"
                  value={scope}
                  disabled={busy || scopeOptions.length === 0}
                  onChange={setScope}
                  options={scopeOptions}
                  placeholder="选择模板作用域"
                />
              )}
            </FormField>
            <FormField
              id="template-import-name"
              label="模板名称（可选）"
              description="留空时优先读取包内模板元数据，再回退为标题。"
            >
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
            <FormField id="template-import-category" label="分类（可选）">
              {() => (
                <SelectControl
                  id="template-import-category"
                  value={category}
                  disabled={busy}
                  onChange={(value) =>
                    setCategory(value as DocumentTemplateCategory)
                  }
                  options={TEMPLATE_CATEGORY_OPTIONS}
                />
              )}
            </FormField>
            <FormField id="template-import-audience" label="默认受众（可选）">
              {() => (
                <SelectControl
                  id="template-import-audience"
                  value={defaultAudience}
                  disabled={busy}
                  onChange={setDefaultAudience}
                  options={audienceOptions}
                />
              )}
            </FormField>
            <FormField
              id="template-import-title-pattern"
              label="标题模式（可选）"
            >
              {(control) => (
                <Input
                  {...control}
                  value={titlePattern}
                  maxLength={200}
                  disabled={busy}
                  onChange={(event) => setTitlePattern(event.target.value)}
                />
              )}
            </FormField>
          </div>
          <FormField id="template-import-description" label="模板说明（可选）">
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
          <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <div className="flex items-start gap-2">
              <Checkbox
                id={inlineId}
                checked={inlineMissingSnippets}
                disabled={busy}
                onCheckedChange={(checked) =>
                  setInlineMissingSnippets(checked === true)
                }
              />
              <div className="space-y-1">
                <Label htmlFor={inlineId}>内联展开缺失的复用内容片段</Label>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  普通编辑者导入含缺失复用内容的包时，勾选后会将片段的已批准修订展开为普通正文块，不会自动创建或批准复用内容；不勾选时该篇将被拒绝并提示原因。
                </p>
              </div>
            </div>
          </div>
          {spaces.length === 0 && !writeContext.demo && (
            <p className="text-xs text-muted-foreground">
              当前没有可用的知识空间；仍可导入为项目共享模板。
            </p>
          )}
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
            disabled={!file || scopeOptions.length === 0}
            data-testid="template-import-submit"
          >
            导入模板
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
