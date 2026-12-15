import { randomId } from "../../utils/randomId.ts";
import React, { useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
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
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { queuePendingLiveTranslation } from "./pendingVariantTranslation.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { localePattern } from "../spaces/SpaceMetadataFields.tsx";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";
import type {
  CreateDocumentVariantInput,
  EditorService,
  ReferenceDocument,
} from "../../services/editorService.ts";

const PRESET_LOCALES = LOCALE_PRESETS;

const AUDIENCE_OPTIONS: NonNullable<CreateDocumentVariantInput["audience"]>[] =
  ["Public", "Customer", "Partner", "Internal", "Private"];

interface AddLocaleVariantModalProps {
  document: ReferenceDocument;
  currentLocale: string;
  initialTargetLocale?: string;
  editorService: EditorService;
  aiAuthoringEnabled?: boolean;
  frozen?: boolean;
  onClose: () => void;
  onCreated: (newLocale: string, updatedDocument: ReferenceDocument) => void;
}

export const AddLocaleVariantModal: React.FC<AddLocaleVariantModalProps> = ({
  document,
  currentLocale,
  initialTargetLocale,
  editorService,
  aiAuthoringEnabled = false,
  frozen = false,
  onClose,
  onCreated,
}) => {
  const canAiTranslate =
    aiAuthoringEnabled && !frozen && document.variants.length > 0;
  const existingSet = useMemo(
    () => new Set(document.variants.map((v) => v.locale.toLowerCase())),
    [document.variants],
  );
  const deletedSet = useMemo(
    () =>
      new Set(
        (document.deletedVariants ?? []).map((v) => v.locale.toLowerCase()),
      ),
    [document.deletedVariants],
  );

  // 2026-11-25 用户直报：不再提供「自定义语言」新增入口；预设之外的存量语言
  // 只在深链指定（如缺失语言跳转）时作为单个候选项出现。
  const requestedExtra =
    initialTargetLocale &&
    !PRESET_LOCALES.some((p) => p.value === initialTargetLocale)
      ? initialTargetLocale
      : null;

  const defaultPreset = useMemo(() => {
    if (
      initialTargetLocale &&
      !existingSet.has(initialTargetLocale.toLowerCase())
    ) {
      return initialTargetLocale;
    }
    const firstAvailable = PRESET_LOCALES.find(
      (p) => !existingSet.has(p.value.toLowerCase()),
    );
    return firstAvailable?.value ?? requestedExtra ?? PRESET_LOCALES[0].value;
  }, [existingSet, initialTargetLocale, requestedExtra]);

  const [selectedPreset, setSelectedPreset] = useState<string>(defaultPreset);
  const [initMode, setInitMode] = useState<"copy" | "blank" | "ai_translate">(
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

  const targetLocale = selectedPreset;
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

    if (initMode === "ai_translate") {
      if (!canAiTranslate || !copyFromLocale) {
        setError("当前不可使用 AI 翻译初始化");
        return;
      }
      const initialTitle =
        sourceVariant?.title?.trim() || `${targetLocale} 草稿`;
      const payload: CreateDocumentVariantInput = {
        locale: targetLocale,
        title: initialTitle,
        audience:
          (sourceVariant?.audience as NonNullable<
            CreateDocumentVariantInput["audience"]
          >) ?? "Customer",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: `b_${randomId().replace(/-/g, "").slice(0, 12)}`,
              content: [],
            },
          ],
        },
      };
      const bodyKey = JSON.stringify({ ...payload, aiSource: copyFromLocale });
      if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
        lastRequest.current = { body: bodyKey, key: randomId() };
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
        queuePendingLiveTranslation(document.documentId, targetLocale, {
          sourceLocale: copyFromLocale,
          basis: effectiveBasis,
        });
        onCreated(targetLocale, res.value);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "创建语言草稿并启动翻译失败",
        );
      } finally {
        setSubmitting(false);
      }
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
                  id: `b_${randomId().replace(/-/g, "").slice(0, 12)}`,
                  content: [],
                },
              ],
            },
          };

    const bodyKey = JSON.stringify(payload);
    if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
      lastRequest.current = { body: bodyKey, key: randomId() };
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

  const busy = submitting;

  return (
    <ModalDialog
      label="添加语言变体"
      title="添加语言变体"
      titleAction={
        <HelpTip
          label="查看语言变体说明"
          side="bottom"
          content="在同一篇文档下新增语言变体：共享统一树节点位置与 Document ID，各自拥有独立的草稿与审校修订流水线。"
        />
      }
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
              disabled={busy}
            >
              <SelectTrigger id="add-variant-locale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESET_LOCALES.map((item) => {
                  const exists = existingSet.has(item.value.toLowerCase());
                  const inTrash = deletedSet.has(item.value.toLowerCase());
                  return (
                    <SelectItem
                      key={item.value}
                      value={item.value}
                      disabled={exists}
                    >
                      {item.label}
                      {exists
                        ? "（已存在）"
                        : inTrash
                          ? "（回收站中 · 添加将重新启用）"
                          : ""}
                    </SelectItem>
                  );
                })}
                {requestedExtra && (
                  <SelectItem value={requestedExtra}>
                    {requestedExtra}（自定义）
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            {deletedSet.has(targetLocale.toLowerCase()) && (
              <Alert className="mt-2" data-testid="reopen-deleted-locale-hint">
                <ConsoleIcon name="info" size={15} />
                <AlertDescription className="text-xs">
                  该语种目前处于回收站中，创建后将重新启用为干净草稿（不会恢复删前的历史批准态）。
                </AlertDescription>
              </Alert>
            )}
          </FormField>

          <FormField id="add-variant-init-mode" label="初始化方式">
            <RadioGroup
              id="add-variant-init-mode"
              value={initMode}
              onValueChange={(value) =>
                setInitMode(value as "copy" | "blank" | "ai_translate")
              }
              className="space-y-2 pt-1"
            >
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="copy"
                  id="variant-mode-copy"
                  disabled={document.variants.length === 0 || busy}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">
                    从已有语言复制底稿（推荐）
                  </div>
                  <div className="text-muted-foreground">
                    克隆源语言的标题、受众与 KDoc 结构块，便于对照翻译。
                  </div>
                </div>
              </label>
              {canAiTranslate && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                  <RadioGroupItem
                    value="ai_translate"
                    id="variant-mode-ai-translate"
                    disabled={busy}
                  />
                  <div className="space-y-0.5 text-xs">
                    <div className="font-medium text-foreground flex items-center gap-1.5">
                      <span>从源语言变体 AI 结构化翻译初始化</span>
                      <Badge
                        variant="outline"
                        className="text-[10px] px-1.5 py-0"
                      >
                        仅生成草稿
                      </Badge>
                    </div>
                    <div className="text-muted-foreground">
                      立即创建对应语言草稿并跳转进入，在草稿正文内实时输出结构化译文；严格保护代码块、图片/附件与引用，绝不自动提审或发布。
                    </div>
                  </div>
                </label>
              )}
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="blank"
                  id="variant-mode-blank"
                  disabled={busy}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">空白草稿</div>
                  <div className="text-muted-foreground">
                    从空白正文起步撰写该语言变体。
                  </div>
                </div>
              </label>
            </RadioGroup>
          </FormField>

          {(initMode === "copy" || initMode === "ai_translate") &&
            document.variants.length > 0 && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField id="add-variant-source-locale" label="源语言">
                  <Select
                    value={copyFromLocale}
                    onValueChange={handleSourceLocaleChange}
                    disabled={busy}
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

                <FormField
                  id="add-variant-copy-basis"
                  label={
                    initMode === "ai_translate" ? "翻译来源基准" : "复制基准"
                  }
                >
                  <Select
                    value={effectiveBasis}
                    onValueChange={(val) =>
                      setCopyBasis(val as "working_copy" | "approved_revision")
                    }
                    disabled={busy}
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

          {initMode !== "ai_translate" && (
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
                disabled={busy}
              />
            </FormField>
          )}

          {initMode === "blank" && (
            <FormField id="add-variant-audience" label="受众分类">
              <Select
                value={audience}
                onValueChange={(v) =>
                  setAudience(
                    v as NonNullable<CreateDocumentVariantInput["audience"]>,
                  )
                }
                disabled={busy}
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
          <Button type="submit" disabled={busy}>
            {submitting
              ? "创建草稿中…"
              : initMode === "ai_translate"
                ? "开始 AI 翻译并创建草稿"
                : "创建语言变体"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};
