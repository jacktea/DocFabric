import React, { useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  DialogFooter,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { localePattern } from "../spaces/SpaceMetadataFields.tsx";
import type {
  CreateDocumentVariantInput,
  EditorService,
  ReferenceDocument,
} from "../../services/editorService.ts";

const PRESET_LOCALES = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" },
  { value: "ko-KR", label: "한국어 (ko-KR)" },
  { value: "fr-FR", label: "Français (fr-FR)" },
  { value: "de-DE", label: "Deutsch (de-DE)" },
  { value: "es-ES", label: "Español (es-ES)" },
];

const CUSTOM_LOCALE_OPTION = "__custom__";

const AUDIENCE_OPTIONS: NonNullable<CreateDocumentVariantInput["audience"]>[] =
  ["Public", "Customer", "Partner", "Internal", "Private"];

interface AddLocaleVariantModalProps {
  document: ReferenceDocument;
  currentLocale: string;
  initialTargetLocale?: string;
  editorService: EditorService;
  onClose: () => void;
  onCreated: (newLocale: string, updatedDocument: ReferenceDocument) => void;
}

export const AddLocaleVariantModal: React.FC<AddLocaleVariantModalProps> = ({
  document,
  currentLocale,
  initialTargetLocale,
  editorService,
  onClose,
  onCreated,
}) => {
  const existingSet = useMemo(
    () => new Set(document.variants.map((v) => v.locale.toLowerCase())),
    [document.variants],
  );

  const defaultPreset = useMemo(() => {
    if (
      initialTargetLocale &&
      !existingSet.has(initialTargetLocale.toLowerCase())
    ) {
      return PRESET_LOCALES.some((p) => p.value === initialTargetLocale)
        ? initialTargetLocale
        : CUSTOM_LOCALE_OPTION;
    }
    const firstAvailable = PRESET_LOCALES.find(
      (p) => !existingSet.has(p.value.toLowerCase()),
    );
    return firstAvailable?.value ?? CUSTOM_LOCALE_OPTION;
  }, [existingSet, initialTargetLocale]);

  const [selectedPreset, setSelectedPreset] = useState<string>(defaultPreset);
  const [customLocale, setCustomLocale] = useState<string>(
    defaultPreset === CUSTOM_LOCALE_OPTION && initialTargetLocale
      ? initialTargetLocale
      : "",
  );
  const [initMode, setInitMode] = useState<"copy" | "blank">(
    document.variants.length > 0 ? "copy" : "blank",
  );
  const defaultSourceLocale =
    document.variants.find((v) => v.locale === currentLocale)?.locale ??
    document.variants[0]?.locale ??
    "";
  const [copyFromLocale, setCopyFromLocale] =
    useState<string>(defaultSourceLocale);
  const [copyBasis, setCopyBasis] = useState<
    "working_copy" | "approved_revision"
  >("working_copy");

  const sourceVariant = useMemo(
    () => document.variants.find((v) => v.locale === copyFromLocale),
    [document.variants, copyFromLocale],
  );

  const [title, setTitle] = useState<string>(
    sourceVariant?.title ?? document.variants[0]?.title ?? "",
  );
  const [audience, setAudience] = useState<
    NonNullable<CreateDocumentVariantInput["audience"]>
  >(
    (sourceVariant?.audience as NonNullable<
      CreateDocumentVariantInput["audience"]
    >) ?? "Customer",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const titleInput = useRef<HTMLInputElement>(null);
  const lastRequest = useRef<{ body: string; key: string } | null>(null);
  useDialogFocus(titleInput);

  const targetLocale =
    selectedPreset === CUSTOM_LOCALE_OPTION
      ? customLocale.trim()
      : selectedPreset;
  const sourceHasApproved = sourceVariant?.approvedRevision != null;
  const effectiveBasis =
    copyBasis === "approved_revision" && !sourceHasApproved
      ? "working_copy"
      : copyBasis;

  const handleSourceLocaleChange = (nextLocale: string) => {
    setCopyFromLocale(nextLocale);
    const nextSource = document.variants.find((v) => v.locale === nextLocale);
    if (nextSource) {
      setTitle(nextSource.title);
      if (nextSource.approvedRevision == null) {
        setCopyBasis("working_copy");
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const localeRegex = new RegExp(`^${localePattern}$`);
    if (!targetLocale || !localeRegex.test(targetLocale)) {
      setError("请输入合法的 BCP-47 语言标识（例如 en-US、ja-JP）");
      return;
    }
    if (existingSet.has(targetLocale.toLowerCase())) {
      setError(`语言变体 ${targetLocale} 已存在，请直接切换到该语言编辑`);
      return;
    }
    const trimmedTitle = title.trim();
    if (initMode === "blank" && !trimmedTitle) {
      setError("空白创建语言变体时，标题不能为空");
      return;
    }

    const payload: CreateDocumentVariantInput =
      initMode === "copy"
        ? {
            locale: targetLocale,
            copyFromLocale,
            copyBasis: effectiveBasis,
            ...(trimmedTitle ? { title: trimmedTitle } : {}),
          }
        : {
            locale: targetLocale,
            title: trimmedTitle,
            audience,
            body: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "paragraph",
                  id: `b_${Date.now().toString(36)}`,
                  content: [{ type: "text", text: "" }],
                },
              ],
            },
          };

    const bodyKey = JSON.stringify(payload);
    if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
      lastRequest.current = { body: bodyKey, key: crypto.randomUUID() };
    }

    setSubmitting(true);
    setError("");
    try {
      const res = await editorService.createVariant(
        document.documentId,
        payload,
        lastRequest.current.key,
      );
      lastRequest.current = null;
      onCreated(targetLocale, res.value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "新增语言变体失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="添加语言变体"
      title="添加语言变体"
      description="在同一篇文档下新增语言变体：共享统一树节点位置与 Document ID，各自拥有独立的草稿与审校修订流水线。"
      layout="panel"
      size="md"
      flushBody
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <FormField id="add-variant-locale" label="目标语言" required>
            <Select
              value={selectedPreset}
              onValueChange={setSelectedPreset}
              disabled={submitting}
            >
              <SelectTrigger id="add-variant-locale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESET_LOCALES.map((item) => {
                  const exists = existingSet.has(item.value.toLowerCase());
                  return (
                    <SelectItem
                      key={item.value}
                      value={item.value}
                      disabled={exists}
                    >
                      {item.label}
                      {exists ? "（已存在）" : ""}
                    </SelectItem>
                  );
                })}
                <SelectItem value={CUSTOM_LOCALE_OPTION}>
                  其他自定义语言标识…
                </SelectItem>
              </SelectContent>
            </Select>
          </FormField>

          {selectedPreset === CUSTOM_LOCALE_OPTION && (
            <FormField
              id="add-variant-custom-locale"
              label="自定义 BCP-47 语言代码"
              required
              description="例如：zh-TW、pt-BR、vi-VN"
            >
              <Input
                id="add-variant-custom-locale"
                placeholder="例如：zh-TW"
                value={customLocale}
                onChange={(e) => setCustomLocale(e.target.value)}
                disabled={submitting}
              />
            </FormField>
          )}

          <FormField id="add-variant-init-mode" label="初始化方式">
            <RadioGroup
              id="add-variant-init-mode"
              value={initMode}
              onValueChange={(value) => setInitMode(value as "copy" | "blank")}
              className="space-y-2 pt-1"
            >
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="copy"
                  id="variant-mode-copy"
                  disabled={document.variants.length === 0 || submitting}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">
                    从已有语言复制底稿（推荐）
                  </div>
                  <div className="text-muted-foreground">
                    克隆源语言的标题、适用版本与 KDoc 结构块，便于对照翻译。
                  </div>
                </div>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="blank"
                  id="variant-mode-blank"
                  disabled={submitting}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">空白草稿</div>
                  <div className="text-muted-foreground">
                    从空白正文起步撰写该语言版本，自动继承项目默认适用产品版本。
                  </div>
                </div>
              </label>
            </RadioGroup>
          </FormField>

          {initMode === "copy" && document.variants.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField id="add-variant-source-locale" label="源语言">
                <Select
                  value={copyFromLocale}
                  onValueChange={handleSourceLocaleChange}
                  disabled={submitting}
                >
                  <SelectTrigger id="add-variant-source-locale">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {document.variants.map((v) => (
                      <SelectItem key={v.locale} value={v.locale}>
                        {v.locale} · {v.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>

              <FormField id="add-variant-copy-basis" label="复制基准">
                <Select
                  value={effectiveBasis}
                  onValueChange={(val) =>
                    setCopyBasis(val as "working_copy" | "approved_revision")
                  }
                  disabled={submitting}
                >
                  <SelectTrigger id="add-variant-copy-basis">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="working_copy">
                      当前工作副本草稿
                    </SelectItem>
                    <SelectItem
                      value="approved_revision"
                      disabled={!sourceHasApproved}
                    >
                      已批准修订
                      {sourceHasApproved
                        ? ` (#${sourceVariant?.approvedRevision})`
                        : "（暂无）"}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
            </div>
          )}

          <FormField
            id="add-variant-title"
            label="新语言文档标题"
            required={initMode === "blank"}
            description={
              initMode === "copy"
                ? "可先保留源语言标题或直接填入译文标题"
                : undefined
            }
          >
            <Input
              ref={titleInput}
              id="add-variant-title"
              placeholder="输入文档标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={submitting}
            />
          </FormField>

          {initMode === "blank" && (
            <FormField id="add-variant-audience" label="受众分类">
              <Select
                value={audience}
                onValueChange={(v) =>
                  setAudience(
                    v as NonNullable<CreateDocumentVariantInput["audience"]>,
                  )
                }
                disabled={submitting}
              >
                <SelectTrigger id="add-variant-audience">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUDIENCE_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {opt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? "创建中…" : "创建语言变体"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};
