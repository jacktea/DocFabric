import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { Alert, AlertDescription } from "@docfabric/ui/components/alert";
import { Badge } from "@docfabric/ui/components/badge";
import { Button } from "@docfabric/ui/components/button";
import { Label } from "@docfabric/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { Switch } from "@docfabric/ui/components/switch";
import { Textarea } from "@docfabric/ui/components/textarea";
import {
  KDOC_AI_DEFAULT_LOCALES,
  KDOC_AI_INSERT_ACTIONS,
  KDOC_AI_SELECTION_ACTIONS,
  KDOC_AI_STRUCTURIZE_HINTS,
  KDOC_AI_TONES,
  type AiApplyMode,
  type CapturedAiAnchor,
  type KdocAiAction,
  type KdocAiContextMeta,
  type KdocAiTone,
  type KdocEditorAiAssistant,
} from "../../core/aiAuthoring.ts";
import { kdocBlockText } from "../../core/diff.ts";
import type { EditorBlockRestriction } from "../../core/extensions.ts";
import { EditorIcon } from "./EditorIcon.tsx";
import { KdocDiffView } from "./KdocDiffView.tsx";

export interface AiAuthoringPanelProps {
  assistant: KdocEditorAiAssistant;
  anchor: CapturedAiAnchor;
  restriction?: EditorBlockRestriction;
  initialAction?: KdocAiAction;
  styleAnchor?: { top: number; left: number };
  onApply: (
    kdocPreview: Record<string, unknown>,
    applyMode: AiApplyMode,
  ) => void;
  onClose: () => void;
}

type PanelStatus = "idle" | "streaming" | "ready" | "error";

export function AiAuthoringPanel({
  assistant,
  anchor,
  restriction,
  initialAction,
  styleAnchor,
  onApply,
  onClose,
}: AiAuthoringPanelProps) {
  const actionOptions =
    anchor.mode === "insert"
      ? KDOC_AI_INSERT_ACTIONS
      : KDOC_AI_SELECTION_ACTIONS;
  const defaultAction: KdocAiAction =
    initialAction ?? (anchor.mode === "insert" ? "draft" : "rewrite");

  const localeOptions = useMemo(() => {
    const base = assistant.targetLocales ?? KDOC_AI_DEFAULT_LOCALES;
    const current = (assistant.locale ?? "").toLowerCase();
    const filtered = base.filter(
      (item) => item.value.toLowerCase() !== current,
    );
    return filtered.length > 0 ? filtered : base;
  }, [assistant.targetLocales, assistant.locale]);

  const structurizeHints = useMemo(
    () =>
      KDOC_AI_STRUCTURIZE_HINTS.filter(
        (hint) =>
          !restriction?.containers ||
          restriction.containers.includes(hint.kind),
      ),
    [restriction],
  );

  const [action, setAction] = useState<KdocAiAction>(defaultAction);
  const [tone, setTone] = useState<KdocAiTone>("technical");
  const [targetLocale, setTargetLocale] = useState<string>(
    localeOptions[0]?.value ?? "en-US",
  );
  const [instruction, setInstruction] = useState("");
  const [useProjectKnowledge, setUseProjectKnowledge] = useState(false);

  const [status, setStatus] = useState<PanelStatus>("idle");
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
  const [errorInfo, setErrorInfo] = useState<{
    code?: string;
    status?: number;
    message: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const instructionRef = useRef<HTMLTextAreaElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    instructionRef.current?.focus({ preventScroll: true });
    const timer = window.requestAnimationFrame(() => {
      instructionRef.current?.focus({ preventScroll: true });
    });
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // 若子下拉菜单（如 Radix Select/Popover）已打开，交由子浮层优先处理 Esc。
      const active = document.activeElement;
      if (
        active?.closest("[data-radix-popper-content-wrapper]") ||
        document.querySelector('[role="listbox"][data-state="open"]')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      abortRef.current?.abort();
      abortRef.current = null;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.cancelAnimationFrame(timer);
      window.removeEventListener("keydown", onWindowKeyDown, true);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus((prev) => (prev === "streaming" ? "idle" : prev));
  }, []);

  const handleClose = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  }, [onClose]);

  const previewTiptapBlocks = useMemo<JSONContent[] | null>(() => {
    if (!kdocPreview) return null;
    const converted = kdocToTiptap(kdocPreview);
    if (!converted.ok || !Array.isArray(converted.value.content)) return null;
    return converted.value.content as JSONContent[];
  }, [kdocPreview]);

  const runGenerate = useCallback(
    async (overrideInstruction?: string) => {
      if (assistant.disabled) {
        setStatus("error");
        setErrorInfo({
          message:
            assistant.disabledReason ||
            "当前状态不可使用 AI 写作，请检查权限或网络连接。",
        });
        return;
      }

      const trimmedInstruction = (overrideInstruction ?? instruction).trim();
      if (
        action === "draft" &&
        !trimmedInstruction &&
        !anchor.selectedText &&
        !anchor.surroundingContext
      ) {
        setStatus("error");
        setErrorInfo({
          message: "请输入起草指令或提供上下文后再开始生成。",
        });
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
      setErrorInfo(null);

      let latestPreview: Record<string, unknown> | null = null;
      let sawError = false;

      try {
        await assistant.stream(
          {
            action,
            ...(trimmedInstruction ? { instruction: trimmedInstruction } : {}),
            ...(anchor.selectedText
              ? { selectedText: anchor.selectedText }
              : {}),
            ...(anchor.selectedKdoc
              ? { selectedKdoc: anchor.selectedKdoc }
              : {}),
            ...(anchor.surroundingContext
              ? { surroundingContext: anchor.surroundingContext }
              : {}),
            ...(action === "tone" ? { tone } : {}),
            ...(action === "translate_selection" ? { targetLocale } : {}),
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
              if (!latestPreview) {
                setStatus("error");
                setErrorInfo({
                  message:
                    "AI 未返回有效的规范化 KDoc 预览，内容未写入编辑器，请重试。",
                });
                return;
              }
              const parsed = kdocToTiptap(latestPreview);
              if (!parsed.ok) {
                setStatus("error");
                setErrorInfo({
                  message:
                    "AI 预览结构未通过 KDoc V1 校验，已阻止写入，请重试。",
                });
                return;
              }
              setStatus("ready");
            },
            onError: (err) => {
              if (controller.signal.aborted) return;
              sawError = true;
              setStatus("error");
              setErrorInfo(err);
            },
          },
          controller.signal,
        );

        if (!controller.signal.aborted && !sawError) {
          setStatus((prev) => {
            if (prev !== "streaming") return prev;
            if (latestPreview && kdocToTiptap(latestPreview).ok) {
              return "ready";
            }
            setErrorInfo({
              message: "生成流已结束但未收到有效 KDoc 预览，请重试。",
            });
            return "error";
          });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setStatus("error");
        setErrorInfo({
          message:
            err instanceof Error && err.message
              ? err.message
              : "AI 流式请求失败，请稍后重试。",
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [
      action,
      anchor.selectedKdoc,
      anchor.selectedText,
      anchor.surroundingContext,
      assistant,
      instruction,
      targetLocale,
      tone,
      useProjectKnowledge,
    ],
  );

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    }
  };

  const canReplace = anchor.mode !== "insert" && anchor.sourceBlocks.length > 0;
  const showKnowledgeFallbackNotice =
    !assistant.knowledgeAssistantEnabled ||
    (contextMeta !== null &&
      contextMeta.knowledgeRequested &&
      !contextMeta.knowledgeAvailable);

  const previewSummaryText = useMemo(() => {
    if (!previewTiptapBlocks) return "";
    return previewTiptapBlocks
      .map((node) => kdocBlockText(node))
      .filter(Boolean)
      .join("\n\n");
  }, [previewTiptapBlocks]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label="AI 写作与改写浮层"
      data-testid="kdoc-ai-panel"
      className="kdoc-ai-panel"
      style={
        styleAnchor
          ? {
              top: Math.max(8, styleAnchor.top),
              left: Math.max(8, styleAnchor.left),
            }
          : undefined
      }
      onKeyDown={handlePanelKeyDown}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-primary">
            <EditorIcon name="sparkles" size={14} />
          </span>
          <span className="text-xs font-semibold text-foreground truncate">
            {anchor.mode === "insert"
              ? "AI 起草与结构化生成"
              : "AI 选区改写与优化"}
          </span>
          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
            预览确认后写入
          </Badge>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="关闭 AI 写作浮层"
          data-testid="kdoc-ai-close"
          onClick={handleClose}
        >
          <EditorIcon name="x" size={14} />
        </Button>
      </div>

      {anchor.selectedText && (
        <div className="mt-2.5 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">当前选区：</span>
          <span className="line-clamp-2 break-words">
            {anchor.selectedText}
          </span>
        </div>
      )}

      <div className="mt-2.5 space-y-2.5">
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label="AI 动作选择"
        >
          {actionOptions.map((item) => {
            const active = action === item.action;
            return (
              <Button
                key={item.action}
                type="button"
                variant={active ? "secondary" : "outline"}
                size="xs"
                aria-pressed={active}
                data-testid={`kdoc-ai-action-${item.action}`}
                disabled={status === "streaming"}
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

        {action === "tone" && (
          <div className="flex items-center gap-2">
            <Label
              htmlFor="kdoc-ai-tone-select"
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
                id="kdoc-ai-tone-select"
                size="sm"
                aria-label="目标语气"
                className="w-44 text-xs"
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

        {action === "translate_selection" && (
          <div className="flex items-center gap-2">
            <Label
              htmlFor="kdoc-ai-target-locale"
              className="text-xs text-muted-foreground shrink-0"
            >
              翻译目标语言
            </Label>
            <Select
              value={targetLocale}
              onValueChange={setTargetLocale}
              disabled={status === "streaming"}
            >
              <SelectTrigger
                id="kdoc-ai-target-locale"
                size="sm"
                aria-label="翻译目标语言"
                className="w-52 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {localeOptions.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {action === "structurize" && structurizeHints.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-muted-foreground mr-1">
              目标结构块：
            </span>
            {structurizeHints.map((hint) => (
              <Button
                key={hint.kind}
                type="button"
                variant="ghost"
                size="xs"
                disabled={status === "streaming"}
                className="h-6 px-2 text-[11px] border border-border"
                onClick={() => setInstruction(hint.instruction)}
              >
                {hint.label}
              </Button>
            ))}
          </div>
        )}

        <div className="space-y-1">
          <Label
            htmlFor="kdoc-ai-instruction"
            className="text-xs text-muted-foreground"
          >
            补充指令{action === "draft" ? "（起草建议必填）" : "（可选）"}
          </Label>
          <Textarea
            ref={instructionRef}
            id="kdoc-ai-instruction"
            rows={2}
            value={instruction}
            disabled={status === "streaming"}
            data-testid="kdoc-ai-instruction"
            placeholder={
              action === "draft"
                ? "描述要起草的段落、步骤或结构化内容（Ctrl/Cmd + Enter 生成）…"
                : "可选补充要求，例如：保持术语一致、控制在两段以内…"
            }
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

        <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label
              htmlFor="kdoc-ai-use-knowledge"
              className="text-xs font-medium text-foreground cursor-pointer"
            >
              参考项目知识库
            </Label>
            <Switch
              id="kdoc-ai-use-knowledge"
              aria-label="参考项目知识库"
              checked={useProjectKnowledge}
              disabled={status === "streaming"}
              onCheckedChange={setUseProjectKnowledge}
            />
          </div>
          {showKnowledgeFallbackNotice && (
            <p
              className="text-[11px] leading-snug text-muted-foreground"
              data-testid="kdoc-ai-knowledge-degraded"
            >
              {contextMeta?.knowledgeRequested &&
              !contextMeta.knowledgeAvailable
                ? "测试阶段提示：项目知识库检索暂不可用，本次已自动降级为当前文档大纲与局部上下文生成。"
                : "测试阶段提示：需启用项目知识库检索后生效；未启用时开启本项将优雅降级为当前文档大纲与局部上下文，不阻断写作。"}
            </p>
          )}
        </div>
      </div>

      {errorInfo && (
        <Alert
          variant="destructive"
          role="alert"
          className="mt-2.5 py-2"
          data-testid="kdoc-ai-error"
        >
          <AlertDescription className="text-xs">
            {errorInfo.message}
          </AlertDescription>
        </Alert>
      )}

      {(status === "streaming" || status === "ready") && (
        <div
          className="mt-2.5 rounded-md border border-border bg-surface p-2.5 space-y-2"
          aria-live="polite"
          data-testid="kdoc-ai-preview"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              {status === "streaming"
                ? "正在流式生成…"
                : "已生成规范化 KDoc 预览（未写入正文）"}
            </span>
            {status === "ready" && previewTiptapBlocks && (
              <Badge variant="success" className="text-[10px] px-1.5 py-0">
                {previewTiptapBlocks.length} 个 KDoc 块已校验
              </Badge>
            )}
          </div>

          {status === "streaming" && (
            <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs text-foreground font-sans">
              {streamText || "等待模型首字输出…"}
            </pre>
          )}

          {status === "ready" && previewTiptapBlocks && (
            <div className="max-h-56 overflow-y-auto space-y-2">
              {canReplace ? (
                <KdocDiffView
                  left={{ label: "原文", blocks: anchor.sourceBlocks }}
                  right={{
                    label: "AI 建议（KDoc 预览）",
                    blocks: previewTiptapBlocks,
                  }}
                  emptyCopy="生成结果与原文相同。"
                />
              ) : (
                <div className="rounded border border-border bg-muted/20 p-2 text-xs text-foreground whitespace-pre-wrap break-words">
                  {previewSummaryText || "（空块）"}
                </div>
              )}
            </div>
          )}

          {citations.length > 0 && (
            <div className="border-t border-border pt-1.5 text-[11px] text-muted-foreground">
              已参考 {citations.length} 条项目知识片段
            </div>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {status === "idle" && (
            <Button
              type="button"
              size="xs"
              data-testid="kdoc-ai-generate"
              disabled={assistant.disabled}
              onClick={() => void runGenerate()}
            >
              <EditorIcon name="sparkles" size={13} />
              开始生成
            </Button>
          )}
          {status === "streaming" && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="kdoc-ai-stop"
              onClick={stopStreaming}
            >
              中止生成
            </Button>
          )}
          {status === "ready" && kdocPreview && (
            <>
              {canReplace && (
                <Button
                  type="button"
                  size="xs"
                  data-testid="kdoc-ai-apply-replace"
                  onClick={() => onApply(kdocPreview, "replace")}
                >
                  {anchor.mode === "selection" ? "替换选区" : "替换当前块"}
                </Button>
              )}
              <Button
                type="button"
                variant={canReplace ? "outline" : "default"}
                size="xs"
                data-testid="kdoc-ai-apply-insert"
                onClick={() => onApply(kdocPreview, "insert_below")}
              >
                {anchor.mode === "insert" ? "插入正文" : "插入下方"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="kdoc-ai-retry"
                onClick={() => void runGenerate()}
              >
                <EditorIcon name="refresh" size={13} />
                重试
              </Button>
            </>
          )}
          {status === "error" && (
            <Button
              type="button"
              size="xs"
              data-testid="kdoc-ai-retry"
              onClick={() => void runGenerate()}
            >
              <EditorIcon name="refresh" size={13} />
              重试
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="kdoc-ai-cancel"
          onClick={handleClose}
        >
          丢弃并关闭
        </Button>
      </div>
    </div>
  );
}
