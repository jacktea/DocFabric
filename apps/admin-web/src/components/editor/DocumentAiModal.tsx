import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { KdocEditor } from "@docfabric/kdoc-editor";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  KDOC_AI_STRUCTURIZE_HINTS,
  KDOC_AI_TONES,
  kdocBlockText,
  renderStreamingMarkdownToHtml,
  type KdocAiAction,
  type KdocAiContextMeta,
  type KdocAiTone,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-diff";
import "@docfabric/kdoc-diff/styles.css";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@docfabric/ui";
import type {
  AiService,
  OrganizationAiSettings,
  ProjectAiSettings,
} from "../../services/aiService.ts";
import { isOrgEmbeddingReady } from "./createKdocAiAssistant.ts";
import {
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";

import { createPreviewHost } from "../../editor/previewHost.ts";
import { HelpTip, ModalDialog, StatusBadge } from "../patterns/index.ts";
import {
  demoServices,
  demoServicesReady,
} from "../../services/demoServices.ts";

export const DOCUMENT_AI_ACTIONS: readonly {
  action: KdocAiAction;
  label: string;
  description: string;
}[] = [
  {
    action: "rewrite",
    label: "重写 / 改写",
    description: "重构全文表达与行文逻辑，保持核心技术语义一致。",
  },
  {
    action: "polish",
    label: "润色",
    description: "优化语言流畅度、准确性与可读性。",
  },
  {
    action: "expand",
    label: "扩写",
    description: "补充细节解释、操作说明与实用上下文。",
  },
  {
    action: "shorten",
    label: "精简",
    description: "提炼要点并移除冗余表述，使全文更紧凑。",
  },
  {
    action: "tone",
    label: "调整语气",
    description: "统一切换整篇文档的写作风格与语气。",
  },
  {
    action: "fix_grammar",
    label: "语法纠错",
    description: "修正错别字、语法及标点，尽量保持原结构。",
  },
  {
    action: "structurize",
    label: "结构化排版",
    description: "将正文整理为标题、步骤条、提示块或表格等规范结构。",
  },
  {
    action: "draft",
    label: "按指令重写",
    description: "根据补充指令重新生成或改造整篇文档。",
  },
];

const SPECIAL_REF_NODE_TYPES = new Set([
  "image",
  "attachment",
  "snippetRef",
  "documentRef",
  "apiRef",
  "embed",
]);

function extractDocumentTextForAi(blocks: JSONContent[]): string {
  const lines: string[] = [];
  for (const node of blocks) {
    const type = node.type ?? "";
    if (type === "heading") {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)));
      const text = kdocBlockText(node).trim();
      if (text) lines.push(`${"#".repeat(level)} ${text}`);
    } else if (type === "codeBlock") {
      const lang =
        typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const code = (node.content ?? []).map((c) => c.text ?? "").join("");
      lines.push(`\`\`\`${lang}\n${code}\n\`\`\``);
    } else {
      const text = kdocBlockText(node).trim();
      if (text) lines.push(text);
    }
  }
  const joined = lines.join("\n\n").trim();
  return joined.length > 30000 ? joined.slice(0, 30000) : joined;
}

function hasSpecialReferenceBlocks(blocks: JSONContent[]): boolean {
  const visit = (nodes?: JSONContent[]): boolean => {
    if (!nodes) return false;
    for (const node of nodes) {
      if (node.type && SPECIAL_REF_NODE_TYPES.has(node.type)) return true;
      if (visit(node.content)) return true;
    }
    return false;
  };
  return visit(blocks);
}

export interface DocumentAiModalProps {
  projectId: string;
  documentId: string;
  locale: string;
  title: string;
  currentContent: JSONContent;
  initialAction?: KdocAiAction;
  frozen?: boolean;
  offline?: boolean;
  blocked?: boolean;
  aiService: AiService;
  projectAiSettings: ProjectAiSettings | null;
  orgAiSettings?: OrganizationAiSettings | null;
  assetService?: AssetService;
  previewHost?: KdocPreviewHostRef;
  onApply: (
    kdocPreview: Record<string, unknown>,
    mode: "replace" | "append",
  ) => void;
  onClose: () => void;
}

type ModalStatus = "idle" | "streaming" | "ready" | "error";

export const DocumentAiModal: React.FC<DocumentAiModalProps> = ({
  projectId,
  documentId,
  locale,
  title,
  currentContent,
  initialAction = "rewrite",
  frozen = false,
  offline = false,
  blocked = false,
  aiService,
  projectAiSettings,
  orgAiSettings,
  assetService,
  previewHost,
  onApply,
  onClose,
}) => {
  const [action, setAction] = useState<KdocAiAction>(initialAction);
  const [tone, setTone] = useState<KdocAiTone>("technical");
  const [instruction, setInstruction] = useState("");
  const [useProjectKnowledge, setUseProjectKnowledge] = useState(false);

  const [status, setStatus] = useState<ModalStatus>("idle");
  const [previewTab, setPreviewTab] = useState<"diff" | "read">("read");
  const [streamText, setStreamText] = useState("");
  const [kdocPreview, setKdocPreview] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [contextMeta, setContextMeta] = useState<KdocAiContextMeta | null>(
    null,
  );
  const [citations, setCitations] = useState<Array<Record<string, unknown>>>(
    [],
  );
  const [errorMsg, setErrorMsg] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const instructionRef = useRef<HTMLTextAreaElement>(null);

  // P8 评审修复：fallback 只在演示会话读 fixture；真实会话回退到 HTTP 服务。
  // useMemo 工厂在首次渲染必然执行，不能无守卫地调用 demoServices()。
  const fallbackAssetService = useMemo<AssetService>(
    () =>
      demoServicesReady() ? demoServices().asset() : new HttpAssetService(),
    [],
  );
  const effectiveAssetService = assetService ?? fallbackAssetService;
  const fallbackImageDisplay = useMemo(
    () => createImageDisplayRef(effectiveAssetService),
    [effectiveAssetService],
  );
  const fallbackAttachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(effectiveAssetService),
    [effectiveAssetService],
  );
  const fallbackSnippetService = useMemo<SnippetService>(
    () =>
      demoServicesReady() ? demoServices().snippet() : new HttpSnippetService(),
    [],
  );
  const fallbackPreviewHost = useMemo<KdocPreviewHostRef>(
    () =>
      previewHost ?? {
        current: createPreviewHost({
          locale,
          projectId,
          assetService: effectiveAssetService,
          snippetService: fallbackSnippetService,
        }),
      },
    [
      effectiveAssetService,
      fallbackSnippetService,
      locale,
      previewHost,
      projectId,
    ],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const currentBlocks = useMemo(
    () => (currentContent.content ?? []) as JSONContent[],
    [currentContent],
  );
  const docText = useMemo(
    () => extractDocumentTextForAi(currentBlocks),
    [currentBlocks],
  );
  const containsSpecialRefs = useMemo(
    () => hasSpecialReferenceBlocks(currentBlocks),
    [currentBlocks],
  );
  const embeddingReady =
    orgAiSettings === undefined ? true : isOrgEmbeddingReady(orgAiSettings);
  const knowledgeAssistantEnabled = Boolean(
    projectAiSettings?.organizationAiEnabled &&
    projectAiSettings?.knowledgeAssistantEnabled &&
    embeddingReady,
  );

  const previewTiptap = useMemo(
    () => (kdocPreview ? kdocToTiptap(kdocPreview) : null),
    [kdocPreview],
  );
  const previewBlocks = useMemo(
    () =>
      previewTiptap?.ok
        ? ((previewTiptap.value.content ?? []) as JSONContent[])
        : null,
    [previewTiptap],
  );
  const streamingHtml = useMemo(() => {
    if (status !== "streaming") return "";
    return renderStreamingMarkdownToHtml(streamText, true);
  }, [status, streamText]);

  const unavailableReason = frozen
    ? "当前文档、空间或项目已归档（409 冻结），禁止使用 AI 修改草稿。"
    : offline
      ? "当前处于离线状态，联网后才可使用整篇 AI 文档操作。"
      : blocked
        ? "当前草稿处于冲突或阻塞状态，请先解决冲突后再执行 AI 操作。"
        : "";

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus((prev) => (prev === "streaming" ? "idle" : prev));
  }, []);

  const runGenerate = useCallback(async () => {
    if (unavailableReason) {
      setStatus("error");
      setErrorMsg(unavailableReason);
      return;
    }
    if (!docText && !instruction.trim()) {
      setStatus("error");
      setErrorMsg("当前正文为空，请输入补充指令后再开始生成。");
      instructionRef.current?.focus();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStatus("streaming");
    setStreamText("");
    setKdocPreview(null);
    setContextMeta(null);
    setCitations([]);
    setErrorMsg("");

    let latestPreview: Record<string, unknown> | null = null;
    let sawError = false;

    try {
      await aiService.streamProjectAiAuthoring(
        projectId,
        {
          targetType: "document",
          entityId: documentId,
          locale,
          action,
          scope: "document",
          instruction: instruction.trim() || null,
          selectedText: docText || null,
          tone: action === "tone" ? tone : null,
          useProjectKnowledge,
        },
        {
          onDelta: (text) => {
            if (controller.signal.aborted) return;
            setStreamText((prev) => prev + text);
          },
          onKdocPreview: (doc) => {
            if (controller.signal.aborted) return;
            latestPreview = doc;
            setKdocPreview(doc);
          },
          onCitations: (items) => {
            if (controller.signal.aborted) return;
            setCitations(items);
          },
          onDone: (meta) => {
            if (controller.signal.aborted) return;
            if (meta?.contextMeta !== undefined) {
              setContextMeta(meta.contextMeta ?? null);
            }
            if (!latestPreview || !kdocToTiptap(latestPreview).ok) {
              setStatus("error");
              setErrorMsg(
                "AI 未返回通过 KDoc V1 校验的文档预览，草稿未被修改，请重试。",
              );
              return;
            }
            setStatus("ready");
          },
          onError: (err) => {
            if (controller.signal.aborted) return;
            sawError = true;
            setStatus("error");
            setErrorMsg(err.message);
          },
        },
        controller.signal,
      );

      if (!controller.signal.aborted && !sawError) {
        if (latestPreview && kdocToTiptap(latestPreview).ok) {
          setStatus((prev) => (prev === "streaming" ? "ready" : prev));
        } else {
          setStatus((prev) => {
            if (prev !== "streaming") return prev;
            setErrorMsg("生成流已结束但未收到有效 KDoc 预览，请重试。");
            return "error";
          });
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setStatus("error");
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : "整篇 AI 文档操作失败，请稍后重试。",
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }, [
    action,
    aiService,
    docText,
    documentId,
    instruction,
    locale,
    projectId,
    tone,
    unavailableReason,
    useProjectKnowledge,
  ]);

  const activeActionMeta =
    DOCUMENT_AI_ACTIONS.find((item) => item.action === action) ??
    DOCUMENT_AI_ACTIONS[0];
  const wide = status === "streaming" || status === "ready";

  return (
    <ModalDialog
      label="整篇文档 AI 操作"
      title={`AI 整篇文档处理（${locale}）`}
      titleAction={
        <HelpTip
          label="查看整篇 AI 处理说明"
          side="bottom"
          content="对当前整篇文档正文执行重写、改写、润色、扩写、精简、语气调整或结构化排版；结果预览确认后写入当前草稿，支持 Ctrl+Z 撤销，绝不自动提审或发布。"
        />
      }
      layout="panel"
      size={wide ? "4xl" : "lg"}
      onClose={() => {
        abortRef.current?.abort();
        onClose();
      }}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-muted-foreground">
            {status === "ready"
              ? "提示：替换或插入后可用 Ctrl/Cmd + Z 一键撤销。"
              : `当前文档：${title || "无标题"}（${currentBlocks.length} 个内容块）`}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
            >
              {status === "ready" ? "暂不应用" : "关闭"}
            </Button>
            {status === "streaming" && (
              <Button
                type="button"
                variant="outline"
                data-testid="doc-ai-stop-btn"
                onClick={handleStop}
              >
                中止生成
              </Button>
            )}
            {(status === "idle" || status === "error") && (
              <Button
                type="button"
                data-testid="doc-ai-generate-btn"
                disabled={Boolean(unavailableReason)}
                onClick={() => void runGenerate()}
              >
                <ConsoleIcon name="snippet" size={14} />
                {status === "error"
                  ? "重新生成"
                  : `开始${activeActionMeta.label}`}
              </Button>
            )}
            {status === "ready" && kdocPreview && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="doc-ai-regenerate-btn"
                  onClick={() => void runGenerate()}
                >
                  <ConsoleIcon name="refresh" size={14} />
                  重新生成
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-testid="doc-ai-append-btn"
                  onClick={() => onApply(kdocPreview, "append")}
                >
                  插入到文末
                </Button>
                <Button
                  type="button"
                  data-testid="doc-ai-replace-btn"
                  onClick={() => onApply(kdocPreview, "replace")}
                >
                  替换整篇正文
                </Button>
              </>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {unavailableReason && (
          <Alert variant="warning" role="alert">
            <ConsoleIcon name="lock" size={16} />
            <AlertDescription className="text-xs">
              {unavailableReason}
            </AlertDescription>
          </Alert>
        )}

        {containsSpecialRefs && (
          <Alert variant="info" role="status">
            <ConsoleIcon name="info" size={16} />
            <AlertDescription className="text-xs">
              当前正文包含图片/附件/文档或片段引用块；若使用「替换整篇正文」，请在「修改对比」核对后应用，或选择「插入到文末」保留原引用块。
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-xs font-medium text-foreground">
              整篇文档操作
            </Label>
            <span className="text-[11px] text-muted-foreground">
              {activeActionMeta.description}
            </span>
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="整篇文档 AI 操作选择"
          >
            {DOCUMENT_AI_ACTIONS.map((item) => {
              const active = action === item.action;
              return (
                <Button
                  key={item.action}
                  type="button"
                  size="xs"
                  variant={active ? "secondary" : "outline"}
                  aria-pressed={active}
                  disabled={status === "streaming"}
                  data-testid={`doc-ai-action-${item.action}`}
                  className={
                    active
                      ? "border-primary/40 bg-accent text-accent-foreground font-medium"
                      : "text-xs"
                  }
                  onClick={() => setAction(item.action)}
                >
                  {item.label}
                </Button>
              );
            })}
          </div>
        </div>

        {action === "tone" && (
          <div className="flex items-center gap-2">
            <Label
              htmlFor="doc-ai-tone-select"
              className="text-xs text-muted-foreground shrink-0"
            >
              目标语气
            </Label>
            <Select
              value={tone}
              onValueChange={(v) => setTone(v as KdocAiTone)}
              disabled={status === "streaming"}
            >
              <SelectTrigger
                id="doc-ai-tone-select"
                size="sm"
                className="w-48 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KDOC_AI_TONES.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {action === "structurize" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">
              快捷结构建议：
            </span>
            {KDOC_AI_STRUCTURIZE_HINTS.map((hint) => (
              <Button
                key={hint.kind}
                type="button"
                variant="ghost"
                size="xs"
                disabled={status === "streaming"}
                className="h-6 border border-border px-2 text-[11px]"
                onClick={() => setInstruction(hint.instruction)}
              >
                {hint.label}
              </Button>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <Label
            htmlFor="doc-ai-instruction"
            className="text-xs text-muted-foreground"
          >
            补充指令{action === "draft" ? "（建议填写具体要求）" : "（可选）"}
          </Label>
          <Textarea
            ref={instructionRef}
            id="doc-ai-instruction"
            rows={2}
            value={instruction}
            disabled={status === "streaming"}
            data-testid="doc-ai-instruction"
            placeholder="例如：保留全部代码示例，按「背景 → 操作步骤 → 常见问题」结构改写（Ctrl/Cmd + Enter 生成）…"
            className="min-h-14 text-xs"
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void runGenerate();
              }
            }}
          />
        </div>

        <div className="rounded-md border border-border bg-muted/30 px-3 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label
              htmlFor="doc-ai-use-knowledge"
              className="text-xs font-medium text-foreground cursor-pointer"
            >
              参考项目知识库
            </Label>
            <Switch
              id="doc-ai-use-knowledge"
              aria-label="参考项目知识库"
              checked={useProjectKnowledge}
              disabled={status === "streaming"}
              onCheckedChange={setUseProjectKnowledge}
            />
          </div>
          {knowledgeAssistantEnabled &&
          !(
            contextMeta !== null &&
            contextMeta.knowledgeRequested &&
            !contextMeta.knowledgeAvailable
          ) ? (
            <p
              data-testid="doc-ai-knowledge-ready"
              className="text-[11px] leading-snug text-primary"
            >
              项目知识库已就绪（按成员 Space 权限召回引用）
              {citations.length > 0
                ? ` · 本次已参考 ${citations.length} 条来源`
                : ""}
              。
            </p>
          ) : (
            <p className="text-[11px] leading-snug text-muted-foreground">
              {contextMeta?.knowledgeRequested &&
              !contextMeta.knowledgeAvailable
                ? "项目知识库检索暂不可用，本次已自动降级为当前文档大纲与全文上下文生成。"
                : "需组织 Embedding 就绪且项目开启知识问答后生效；未就绪时将优雅降级为当前文档上下文。"}
            </p>
          )}
        </div>

        {errorMsg && (
          <Alert
            variant="destructive"
            role="alert"
            data-testid="doc-ai-error-alert"
          >
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">{errorMsg}</AlertDescription>
          </Alert>
        )}

        {status === "streaming" && (
          <div
            className="rounded-lg border border-border bg-surface p-4 space-y-2"
            aria-live="polite"
            data-testid="doc-ai-streaming-preview"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <ConsoleIcon
                  name="refresh"
                  size={14}
                  className="animate-spin text-primary"
                />
                正在实时生成整篇文档内容…
              </span>
              <Badge variant="outline">{activeActionMeta.label}</Badge>
            </div>
            <div
              className="kdoc-body max-h-72 overflow-y-auto"
              dangerouslySetInnerHTML={{ __html: streamingHtml }}
            />
          </div>
        )}

        {status === "ready" && kdocPreview && (
          <div className="space-y-3" data-testid="doc-ai-ready-preview">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="accent">
                已完成：{activeActionMeta.label}
              </StatusBadge>
              <Badge variant="outline">仅更新草稿 · 支持 Ctrl+Z 撤销</Badge>
            </div>
            <Tabs
              value={previewTab}
              onValueChange={(v) => setPreviewTab(v as "diff" | "read")}
            >
              <TabsList>
                <TabsTrigger value="read">效果预览</TabsTrigger>
                <TabsTrigger value="diff">修改对比</TabsTrigger>
              </TabsList>
              <TabsContent value="read" className="mt-2">
                <div
                  className="max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-4"
                  tabIndex={0}
                  role="group"
                  aria-label="只读预览滚动区"
                >
                  {previewTiptap?.ok ? (
                    <KdocEditor
                      value={previewTiptap.value}
                      editable={false}
                      mode="preview"
                      imageSourceMode="asset-only"
                      chrome={{ toc: false }}
                      ariaLabel="AI 整篇文档结果只读预览"
                      locale={locale}
                      imageDisplay={fallbackImageDisplay}
                      attachmentDisplay={fallbackAttachmentDisplay}
                      previewHost={fallbackPreviewHost}
                    />
                  ) : (
                    <Alert variant="destructive" role="alert">
                      <AlertDescription className="text-xs">
                        生成结果未通过 KDoc V1 校验，已阻止写入。
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              </TabsContent>
              <TabsContent value="diff" className="mt-2">
                {previewBlocks ? (
                  <KdocDiffView
                    left={{ label: "当前文档正文", blocks: currentBlocks }}
                    right={{
                      label: `AI ${activeActionMeta.label}建议`,
                      blocks: previewBlocks,
                    }}
                    defaultViewMode="unified"
                    enableSimilarityMatch
                    previewHost={fallbackPreviewHost}
                    emptyCopy="AI 生成结果与当前文档正文完全一致。"
                  />
                ) : (
                  <Alert variant="warning" role="alert">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription className="text-xs">
                      部分 KDoc 结构无法转换为差异视图，可切换「效果预览」查看。
                    </AlertDescription>
                  </Alert>
                )}
              </TabsContent>
            </Tabs>
            {citations.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                已参考 {citations.length} 条项目知识片段
              </p>
            )}
          </div>
        )}
      </div>
    </ModalDialog>
  );
};
