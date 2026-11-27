import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Textarea,
} from "@docfabric/ui";
import {
  type AiAskHistoryTurn,
  type AiCitation,
  type AiService,
} from "../../services/aiService.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import {
  ADMIN_QA_MAX_QUERY_CHARS,
  ADMIN_QA_MAX_ROUNDS,
  adminCitationHref,
  loadAdminQaSession,
  saveAdminQaSession,
  trimAdminQaMessages,
  type ProjectKnowledgeMessage,
} from "./knowledgeDrawerState.ts";

function citationKindLabel(kind: AiCitation["kind"]): string {
  switch (kind) {
    case "faq":
      return "FAQ";
    case "api_contract":
      return "API";
    default:
      return "文档";
  }
}

export interface ProjectKnowledgeDrawerProps {
  open: boolean;
  projectId: string;
  projectName: string;
  defaultLocale: string;
  demo: boolean;
  aiService: AiService;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}

export const ProjectKnowledgeDrawer: React.FC<ProjectKnowledgeDrawerProps> = ({
  open,
  projectId,
  projectName,
  defaultLocale,
  demo,
  aiService,
  triggerRef,
  onClose,
}) => {
  const [messages, setMessages] = useState<ProjectKnowledgeMessage[]>(() =>
    loadAdminQaSession(projectId),
  );
  const [input, setInput] = useState("");
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(open);

  useEffect(() => {
    setMessages(loadAdminQaSession(projectId));
    setInput("");
    setStreamingId(null);
    abortRef.current?.abort();
    abortRef.current = null;
  }, [projectId]);

  useEffect(() => {
    saveAdminQaSession(projectId, messages);
  }, [projectId, messages]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && wasOpenRef.current) {
      requestAnimationFrame(() => triggerRef?.current?.focus());
    }
    wasOpenRef.current = open;
  }, [open, triggerRef]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView?.({ block: "end" });
    }
  }, [open, messages]);

  const stopGeneration = useCallback(
    (markCancelled = true) => {
      if (!abortRef.current) return;
      abortRef.current.abort();
      abortRef.current = null;
      if (streamingId) {
        if (markCancelled) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === streamingId
                ? {
                    ...m,
                    finishReason: "cancelled",
                    content: m.content.trim() ? m.content : "已停止生成。",
                  }
                : m,
            ),
          );
        }
        setStreamingId(null);
      }
    },
    [streamingId],
  );

  const handleClose = useCallback(() => {
    stopGeneration(true);
    onClose();
  }, [onClose, stopGeneration]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleClose]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleClear = () => {
    stopGeneration(false);
    setMessages([]);
    saveAdminQaSession(projectId, []);
    inputRef.current?.focus();
  };

  const handleAsk = async (rawQuery: string) => {
    const q = rawQuery.trim().slice(0, ADMIN_QA_MAX_QUERY_CHARS);
    if (!q) return;
    if (streamingId) stopGeneration(true);

    const history: AiAskHistoryTurn[] = messages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-(ADMIN_QA_MAX_ROUNDS * 2))
      .map((m) => ({ role: m.role, content: m.content.trim() }));

    const userMsg: ProjectKnowledgeMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "user",
      content: q,
    };
    const assistantMsg: ProjectKnowledgeMessage = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "assistant",
      content: "",
    };

    setMessages((prev) =>
      trimAdminQaMessages([...prev, userMsg, assistantMsg]),
    );
    setStreamingId(assistantMsg.id);
    setInput("");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await aiService.askProjectAi(
        projectId,
        {
          query: q,
          history,
          locale: defaultLocale || undefined,
        },
        {
          onDelta: (chunk) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsg.id
                  ? { ...m, content: `${m.content}${chunk}` }
                  : m,
              ),
            );
          },
          onCitations: (citations) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsg.id ? { ...m, citations } : m,
              ),
            );
          },
          onDone: (meta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsg.id
                  ? {
                      ...m,
                      finishReason: meta?.finishReason ?? "stop",
                    }
                  : m,
              ),
            );
            setStreamingId(null);
            abortRef.current = null;
          },
          onError: (err) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsg.id ? { ...m, error: err } : m,
              ),
            );
            setStreamingId(null);
            abortRef.current = null;
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsg.id
            ? {
                ...m,
                error: {
                  status: 503,
                  code: "AI_UNAVAILABLE",
                  message:
                    err instanceof Error
                      ? err.message
                      : "知识助手请求失败，请稍后重试。",
                },
              }
            : m,
        ),
      );
      setStreamingId(null);
      abortRef.current = null;
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-background/50 backdrop-blur-[1px] lg:hidden"
        aria-hidden="true"
        onClick={handleClose}
      />
      <aside
        id="project-knowledge-drawer"
        role="dialog"
        aria-modal="false"
        aria-labelledby="project-knowledge-title"
        data-testid="project-knowledge-drawer"
        className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-surface text-foreground shadow-xl sm:w-[420px]"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="default" className="px-1.5 py-0 text-[10px]">
              AI
            </Badge>
            <div className="min-w-0">
              <h2
                id="project-knowledge-title"
                className="truncate text-sm font-semibold text-foreground"
              >
                项目知识助手
              </h2>
              <p className="truncate text-[11px] text-muted-foreground">
                {projectName} · 仅检索当前成员有权限的内容
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="knowledge-drawer-clear"
              // `aria-disabled` keeps the label at full contrast while a
              // stream is running; a native `disabled` halves the opacity and
              // drops the label under WCAG AA (axe color-contrast).
              aria-disabled={Boolean(streamingId) || messages.length === 0}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-70"
              onClick={() => {
                if (streamingId || messages.length === 0) return;
                handleClear();
              }}
            >
              清空
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="关闭知识助手"
              data-testid="knowledge-drawer-close"
              onClick={handleClose}
            >
              <ConsoleIcon name="close" size={16} />
            </Button>
          </div>
        </header>

        <div
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
          aria-live="polite"
          data-testid="knowledge-drawer-messages"
        >
          {messages.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-muted/30 px-4 py-6 text-center">
              <p className="text-sm font-medium text-foreground">
                向项目知识库提问
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                结合当前项目已授权 Space 的文档、FAQ 与 API
                契约作答，引用支持直达编辑器与块级定位；保留最近 5 轮对话。
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <article
                key={msg.id}
                data-testid={`knowledge-msg-${msg.role}`}
                className={
                  msg.role === "user"
                    ? "rounded-lg border border-primary/25 bg-accent/60 p-3"
                    : "rounded-lg border border-border bg-muted/30 p-3"
                }
              >
                <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
                  <span>{msg.role === "user" ? "你的提问" : "知识助手"}</span>
                  {msg.role === "assistant" &&
                    msg.finishReason === "grounded_refusal" && (
                      <StatusBadge
                        tone="warning"
                        data-testid="knowledge-grounded-refusal"
                      >
                        未找到足够依据 · 诚实拒答
                      </StatusBadge>
                    )}
                </div>

                {msg.error ? (
                  <Alert
                    variant="destructive"
                    role="alert"
                    data-testid="knowledge-drawer-error"
                  >
                    <AlertDescription className="text-xs">
                      {msg.error.message}
                    </AlertDescription>
                  </Alert>
                ) : (
                  <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                    {msg.content ||
                      (streamingId === msg.id
                        ? "正在检索项目知识库并生成回答…"
                        : "")}
                  </div>
                )}

                {msg.role === "assistant" &&
                  msg.citations &&
                  msg.citations.length > 0 && (
                    <div
                      className="mt-2.5 space-y-1.5 border-t border-border/70 pt-2"
                      data-testid="knowledge-drawer-citations"
                    >
                      <div className="text-[11px] font-medium text-muted-foreground">
                        参考来源（{msg.citations.length}）
                      </div>
                      {msg.citations.map((citation) => {
                        const href = adminCitationHref(
                          projectId,
                          citation,
                          defaultLocale,
                          demo,
                        );
                        return (
                          <a
                            key={`${citation.index}-${citation.id}`}
                            href={href}
                            data-testid="knowledge-citation-link"
                            onClick={() => {
                              if (
                                typeof window !== "undefined" &&
                                window.innerWidth < 1024
                              ) {
                                handleClose();
                              }
                            }}
                            className="block rounded-md border border-border bg-surface p-2 transition-colors hover:border-primary/50"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="secondary"
                                className="px-1.5 py-0 text-[10px]"
                              >
                                [{citation.index}]{" "}
                                {citationKindLabel(citation.kind)}
                              </Badge>
                              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                                {citation.title}
                              </span>
                              {citation.blockId && (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  #{citation.blockId}
                                </span>
                              )}
                            </div>
                            {citation.headingPath.length > 0 && (
                              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {citation.headingPath.join(" › ")}
                              </div>
                            )}
                            {citation.snippet && (
                              <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-secondary-foreground">
                                {citation.snippet}
                              </p>
                            )}
                          </a>
                        );
                      })}
                    </div>
                  )}
              </article>
            ))
          )}
          <div ref={listEndRef} />
        </div>

        <form
          className="shrink-0 space-y-2 border-t border-border bg-muted/30 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleAsk(input);
          }}
        >
          <Textarea
            ref={inputRef}
            aria-label="输入知识助手问题"
            data-testid="knowledge-drawer-input"
            rows={2}
            maxLength={ADMIN_QA_MAX_QUERY_CHARS}
            value={input}
            placeholder="针对当前项目知识库提问…（Enter 发送，Shift+Enter 换行）"
            className="min-h-14 resize-none bg-surface text-xs"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleAsk(input);
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            {streamingId && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="knowledge-drawer-stop"
                onClick={() => stopGeneration(true)}
              >
                停止生成
              </Button>
            )}
            <Button
              type="submit"
              size="xs"
              data-testid="knowledge-drawer-submit"
              disabled={Boolean(streamingId) || !input.trim()}
            >
              发送提问
            </Button>
          </div>
        </form>
      </aside>
    </>
  );
};
